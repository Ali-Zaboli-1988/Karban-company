import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, lt, ne, or } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { privateFiles } from '../database/schema.js';
import { S3StorageService } from './s3-storage.service.js';

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STALE_SCAN_GRACE_MS = 10 * 60 * 1000;
const BATCH_SIZE = 50;

export type PrivateFileMaintenanceResult = {
  staleScansRecovered: number;
  expiredUploadsRejected: number;
  stagingObjectsDeleted: number;
  storageDeleteFailures: number;
};

@Injectable()
export class PrivateFilesMaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PrivateFilesMaintenanceService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly storage: S3StorageService,
    config: ConfigService,
  ) {
    const production = config.get<string>('NODE_ENV') === 'production';
    const enabledSetting = config.get<string>('PRIVATE_FILE_MAINTENANCE_ENABLED')?.trim();
    this.enabled = enabledSetting ? enabledSetting === 'true' : production;
    const configuredInterval = Number(config.get<string>('PRIVATE_FILE_MAINTENANCE_INTERVAL_MS', String(DEFAULT_INTERVAL_MS)));
    this.intervalMs = Number.isInteger(configuredInterval) &&
      configuredInterval >= MIN_INTERVAL_MS &&
      configuredInterval <= MAX_INTERVAL_MS
      ? configuredInterval
      : DEFAULT_INTERVAL_MS;
  }

  onApplicationBootstrap(): void {
    if (!this.enabled) return;
    this.scheduleNextRun();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<PrivateFileMaintenanceResult> {
    const result: PrivateFileMaintenanceResult = {
      staleScansRecovered: 0,
      expiredUploadsRejected: 0,
      stagingObjectsDeleted: 0,
      storageDeleteFailures: 0,
    };

    if (!this.storage.isConfigured() || this.running) return result;
    this.running = true;

    try {
      const now = new Date();
      const staleBefore = new Date(now.getTime() - STALE_SCAN_GRACE_MS);

      const staleCandidates = await this.db.select({ id: privateFiles.id })
        .from(privateFiles)
        .where(and(
          eq(privateFiles.scanStatus, 'scanning'),
          lt(privateFiles.updatedAt, staleBefore),
          ne(privateFiles.status, 'deleted'),
          ne(privateFiles.status, 'rejected'),
        ))
        .orderBy(asc(privateFiles.updatedAt))
        .limit(BATCH_SIZE);

      for (const candidate of staleCandidates) {
        const [recovered] = await this.db.update(privateFiles).set({
          scanStatus: 'failed',
          updatedAt: now,
        }).where(and(
          eq(privateFiles.id, candidate.id),
          eq(privateFiles.scanStatus, 'scanning'),
          lt(privateFiles.updatedAt, staleBefore),
          ne(privateFiles.status, 'deleted'),
          ne(privateFiles.status, 'rejected'),
        )).returning({ id: privateFiles.id });

        if (recovered) result.staleScansRecovered += 1;
      }

      const expiredCandidates = await this.db.select({
        id: privateFiles.id,
        stagingObjectKey: privateFiles.stagingObjectKey,
      }).from(privateFiles)
        .where(and(
          eq(privateFiles.status, 'upload_pending'),
          lt(privateFiles.uploadExpiresAt, now),
          or(
            ne(privateFiles.scanStatus, 'scanning'),
            lt(privateFiles.updatedAt, staleBefore),
          ),
        ))
        .orderBy(asc(privateFiles.uploadExpiresAt))
        .limit(BATCH_SIZE);

      for (const candidate of expiredCandidates) {
        const [expired] = await this.db.update(privateFiles).set({
          status: 'rejected',
          scanStatus: 'failed',
          updatedAt: now,
        }).where(and(
          eq(privateFiles.id, candidate.id),
          eq(privateFiles.status, 'upload_pending'),
          lt(privateFiles.uploadExpiresAt, now),
          or(
            ne(privateFiles.scanStatus, 'scanning'),
            lt(privateFiles.updatedAt, staleBefore),
          ),
        )).returning({ id: privateFiles.id, stagingObjectKey: privateFiles.stagingObjectKey });

        if (!expired) continue;
        result.expiredUploadsRejected += 1;

        try {
          await this.storage.deleteObject(expired.stagingObjectKey);
          result.stagingObjectsDeleted += 1;
        } catch {
          result.storageDeleteFailures += 1;
          this.logger.warn('Expired staging object could not be deleted; provider lifecycle cleanup is required.');
        }
      }
    } finally {
      this.running = false;
    }

    return result;
  }

  private scheduleNextRun(): void {
    if (!this.enabled) return;
    this.timer = setTimeout(() => {
      void this.runScheduledPass();
    }, this.intervalMs);
    this.timer.unref();
  }

  private async runScheduledPass(): Promise<void> {
    try {
      const result = await this.runOnce();
      if (result.staleScansRecovered || result.expiredUploadsRejected || result.storageDeleteFailures) {
        this.logger.log(
          `Private-file maintenance completed: staleScansRecovered=${result.staleScansRecovered}, ` +
          `expiredUploadsRejected=${result.expiredUploadsRejected}, ` +
          `stagingObjectsDeleted=${result.stagingObjectsDeleted}, ` +
          `storageDeleteFailures=${result.storageDeleteFailures}.`,
        );
      }
    } catch {
      this.logger.error('Private-file maintenance failed; no files were activated or made publicly accessible.');
    } finally {
      this.scheduleNextRun();
    }
  }
}
