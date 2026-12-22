import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { auditLogs, jobs, notifications } from '../database/schema.js';

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 500;
const MAX_BATCHES_PER_RUN = 5;
const JOB_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

export type JobExpiryMaintenanceResult = { expiredJobs: number; batches: number };

@Injectable()
export class JobsMaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(JobsMaintenanceService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly batchSize: number;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private stopping = false;

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    config: ConfigService,
  ) {
    const production = config.get<string>('NODE_ENV') === 'production';
    const enabledSetting = config.get<string>('JOB_EXPIRY_MAINTENANCE_ENABLED')?.trim();
    this.enabled = enabledSetting ? enabledSetting === 'true' : production;
    const interval = Number(config.get<string>('JOB_EXPIRY_INTERVAL_MS', String(DEFAULT_INTERVAL_MS)));
    this.intervalMs = Number.isInteger(interval) && interval >= MIN_INTERVAL_MS && interval <= MAX_INTERVAL_MS
      ? interval : DEFAULT_INTERVAL_MS;
    const batchSize = Number(config.get<string>('JOB_EXPIRY_BATCH_SIZE', String(DEFAULT_BATCH_SIZE)));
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

  async runOnce(): Promise<JobExpiryMaintenanceResult> {
    const result: JobExpiryMaintenanceResult = { expiredJobs: 0, batches: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      for (let batch = 0; batch < MAX_BATCHES_PER_RUN; batch += 1) {
        const count = await this.expireBatch();
        if (count === 0) break;
        result.expiredJobs += count;
        result.batches += 1;
        if (count < this.batchSize) break;
      }
    } finally {
      this.running = false;
    }
    return result;
  }

  private async expireBatch(): Promise<number> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const due = await tx.select({
        id: jobs.id,
        title: jobs.title,
        createdByUserId: jobs.createdByUserId,
        expiresAt: jobs.expiresAt,
      }).from(jobs).where(and(
        eq(jobs.status, 'published'),
        eq(jobs.isDemo, false),
        or(isNull(jobs.expiresAt), lte(jobs.expiresAt, now)),
      )).orderBy(asc(jobs.expiresAt))
        .for('update', { skipLocked: true })
        .limit(this.batchSize);

      if (due.length === 0) return 0;
      const ids = due.map((job) => job.id);
      const expired = await tx.update(jobs).set({ status: 'expired', updatedAt: now }).where(and(
        inArray(jobs.id, ids),
        eq(jobs.status, 'published'),
        eq(jobs.isDemo, false),
        or(isNull(jobs.expiresAt), lte(jobs.expiresAt, now)),
      )).returning({
        id: jobs.id,
        title: jobs.title,
        createdByUserId: jobs.createdByUserId,
        expiresAt: jobs.expiresAt,
      });

      for (const job of expired) {
        await tx.insert(notifications).values({
          userId: job.createdByUserId,
          type: 'job_expired',
          title: 'مهلت انتشار آگهی به پایان رسید',
          body: `آگهی «${job.title}» منقضی شد.`,
          data: { jobId: job.id },
        });
        await tx.insert(auditLogs).values({
          actorUserId: null,
          action: 'job.expired',
          entityType: 'job',
          entityId: job.id,
          metadata: { expiresAt: job.expiresAt?.toISOString() ?? null, lifetimeMs: JOB_LIFETIME_MS },
          ipAddress: null,
        });
      }
      return expired.length;
    });
  }

  private scheduleNextRun(): void {
    if (!this.enabled || this.stopping) return;
    this.timer = setTimeout(() => { void this.runScheduledPass(); }, this.intervalMs);
    this.timer.unref();
  }

  private async runScheduledPass(): Promise<void> {
    try {
      const result = await this.runOnce();
      if (result.expiredJobs > 0) {
        this.logger.log(`Job expiry maintenance marked ${result.expiredJobs} jobs expired in ${result.batches} batches.`);
      }
    } catch (error) {
      const errorType = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(`Job expiry maintenance failed (${errorType}); expired jobs remain excluded from public search by expires_at.`);
    } finally {
      if (!this.stopping) this.scheduleNextRun();
    }
  }
}
