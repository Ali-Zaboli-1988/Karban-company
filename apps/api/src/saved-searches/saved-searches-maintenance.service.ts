import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { EmailService } from '../email/email.service.js';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { savedSearches, userRoles, users, type SavedSearchFilters } from '../database/schema.js';
import { JobsService } from '../jobs/jobs.service.js';

const DEFAULT_INTERVAL_MS = 60 * 60 * 1000;
const MIN_INTERVAL_MS = 15 * 60 * 1000;
const MAX_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 20;
const MAX_BATCH_SIZE = 20;
const LEASE_MS = 15 * 60 * 1000;
const EMAIL_BATCH_SIZE = 20;

export type SavedSearchMaintenanceResult = {
  processed: number;
  emailsSent: number;
  skipped: number;
  failed: number;
};

type ClaimedSearch = {
  id: string;
  name: string;
  filters: SavedSearchFilters;
  lastNotifiedAt: Date;
  lastNotifiedJobId: string | null;
  email: string;
  emailVerifiedAt: Date | null;
  leaseUntil: Date;
};

@Injectable()
export class SavedSearchesMaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SavedSearchesMaintenanceService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private stopping = false;

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly jobs: JobsService,
    private readonly email: EmailService,
    config: ConfigService,
  ) {
    const production = config.get<string>('NODE_ENV') === 'production';
    const enabledSetting = config.get<string>('SAVED_SEARCH_NOTIFICATIONS_ENABLED')?.trim();
    this.enabled = enabledSetting ? enabledSetting === 'true' : production;
    const interval = Number(config.get<string>('SAVED_SEARCH_NOTIFICATIONS_INTERVAL_MS', String(DEFAULT_INTERVAL_MS)));
    this.intervalMs = Number.isInteger(interval) && interval >= MIN_INTERVAL_MS && interval <= MAX_INTERVAL_MS
      ? interval : DEFAULT_INTERVAL_MS;
    const batchSize = Number(config.get<string>('SAVED_SEARCH_NOTIFICATIONS_BATCH_SIZE', String(DEFAULT_BATCH_SIZE)));
    this.batchSize = Number.isInteger(batchSize) && batchSize >= 1 && batchSize <= MAX_BATCH_SIZE
      ? batchSize : DEFAULT_BATCH_SIZE;
  }

  onApplicationBootstrap(): void {
    if (this.enabled) this.scheduleNextRun();
  }

  onApplicationShutdown(): void {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<SavedSearchMaintenanceResult> {
    const result: SavedSearchMaintenanceResult = { processed: 0, emailsSent: 0, skipped: 0, failed: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      const claimed = await this.claimBatch();
      for (const search of claimed) {
        const checkedAt = new Date();
        try {
          if (!search.emailVerifiedAt) {
            await this.finalize(search, checkedAt, null);
            result.skipped += 1;
            continue;
          }
          const [stillEnabled] = await this.db.select({ id: savedSearches.id })
            .from(savedSearches)
            .innerJoin(users, eq(savedSearches.userId, users.id))
            .innerJoin(userRoles, and(eq(userRoles.userId, users.id), eq(userRoles.role, 'candidate')))
            .where(and(
              eq(savedSearches.id, search.id),
              eq(savedSearches.emailEnabled, true),
              eq(savedSearches.notificationLeaseUntil, search.leaseUntil),
              eq(users.status, 'active'),
              isNotNull(users.emailVerifiedAt),
            )).limit(1);
          if (!stillEnabled) {
            result.skipped += 1;
            continue;
          }

          const matches = await this.jobs.findNewMatches(
            search.filters,
            search.lastNotifiedAt,
            checkedAt,
            search.lastNotifiedJobId,
            EMAIL_BATCH_SIZE + 1,
          );
          if (matches.length === 0) {
            await this.finalize(search, checkedAt, null);
            result.processed += 1;
            continue;
          }

          const emailMatches = matches.slice(0, EMAIL_BATCH_SIZE);
          await this.email.sendSavedSearchMatches(search.email, search.name, search.filters, emailMatches);
          const hasMore = matches.length > EMAIL_BATCH_SIZE;
          const lastSent = emailMatches[emailMatches.length - 1];
          await this.finalize(
            search,
            hasMore ? (lastSent.publishedAt ?? checkedAt) : checkedAt,
            hasMore ? lastSent.id : null,
          );
          result.processed += 1;
          result.emailsSent += 1;
        } catch (error) {
          await this.releaseLease(search).catch(() => undefined);
          result.failed += 1;
          const errorType = error instanceof Error ? error.name : 'UnknownError';
          this.logger.warn(`Saved search notification failed (${errorType}); it will be retried after the lease is released.`);
        }
      }
    } finally {
      this.running = false;
    }
    return result;
  }

  private async claimBatch(): Promise<ClaimedSearch[]> {
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + LEASE_MS);
    return this.db.transaction(async (tx) => {
      const rows = await tx.select({
        id: savedSearches.id,
        name: savedSearches.name,
        filters: savedSearches.filters,
        lastNotifiedAt: savedSearches.lastNotifiedAt,
        lastNotifiedJobId: savedSearches.lastNotifiedJobId,
        email: users.email,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(savedSearches)
        .innerJoin(users, eq(savedSearches.userId, users.id))
        .innerJoin(userRoles, and(eq(userRoles.userId, users.id), eq(userRoles.role, 'candidate')))
        .where(and(
          eq(savedSearches.emailEnabled, true),
          eq(users.status, 'active'),
          or(isNull(savedSearches.notificationLeaseUntil), lt(savedSearches.notificationLeaseUntil, now)),
        ))
        .orderBy(asc(savedSearches.lastNotifiedAt), asc(savedSearches.createdAt))
        .for('update', { skipLocked: true })
        .limit(this.batchSize);
      if (rows.length === 0) return [];
      await tx.update(savedSearches).set({ notificationLeaseUntil: leaseUntil, updatedAt: now })
        .where(and(
          inArray(savedSearches.id, rows.map((row) => row.id)),
          eq(savedSearches.emailEnabled, true),
        ));
      return rows.map((row) => ({ ...row, leaseUntil }));
    });
  }

  private async finalize(search: ClaimedSearch, lastNotifiedAt: Date, lastNotifiedJobId: string | null): Promise<void> {
    await this.db.update(savedSearches).set({
      lastNotifiedAt,
      lastNotifiedJobId,
      notificationLeaseUntil: null,
      updatedAt: new Date(),
    }).where(and(
      eq(savedSearches.id, search.id),
      eq(savedSearches.notificationLeaseUntil, search.leaseUntil),
    ));
  }

  private async releaseLease(search: ClaimedSearch): Promise<void> {
    await this.db.update(savedSearches).set({
      notificationLeaseUntil: null,
      updatedAt: new Date(),
    }).where(and(
      eq(savedSearches.id, search.id),
      eq(savedSearches.notificationLeaseUntil, search.leaseUntil),
    ));
  }

  private scheduleNextRun(): void {
    if (!this.enabled || this.stopping) return;
    this.timer = setTimeout(() => { void this.runScheduledPass(); }, this.intervalMs);
    this.timer.unref();
  }

  private async runScheduledPass(): Promise<void> {
    try {
      const result = await this.runOnce();
      if (result.processed || result.emailsSent || result.failed) {
        this.logger.log(`Saved search notifications: ${JSON.stringify(result)}.`);
      }
    } catch (error) {
      const errorType = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(`Saved search maintenance failed (${errorType}); unprocessed searches remain eligible for retry.`);
    } finally {
      if (!this.stopping) this.scheduleNextRun();
    }
  }
}
