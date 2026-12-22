import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, inArray, lt, ne, or } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { candidateProfiles, companies, privateFiles } from '../database/schema.js';
import { S3StorageService } from './s3-storage.service.js';

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STALE_SCAN_GRACE_MS = 10 * 60 * 1000;
const ORPHAN_OBJECT_GRACE_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 50;
const RECONCILIATION_PAGE_SIZE = 100;
const MANAGED_PREFIXES = ['staging/', 'private/'] as const;

export type PrivateFileReconciliationResult = {
  pagesScanned: number;
  objectsInspected: number;
  orphanStagingCandidates: number;
  staleStagingMetadataCandidates: number;
  orphanPrivateCandidates: number;
  privateObjectsForRetention: number;
  legacyProtectedObjects: number;
  recentObjectsSkipped: number;
  unknownAgeObjectsSkipped: number;
};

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
  private reconciling = false;
  private readonly reconciliationTokens = new Map<(typeof MANAGED_PREFIXES)[number], string>();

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

  /**
   * Read-only S3 reconciliation. It inspects one bounded page per managed
   * prefix and never deletes or modifies an object.
   */
  async reconcileObjectPageOnce(): Promise<PrivateFileReconciliationResult> {
    const result: PrivateFileReconciliationResult = {
      pagesScanned: 0,
      objectsInspected: 0,
      orphanStagingCandidates: 0,
      staleStagingMetadataCandidates: 0,
      orphanPrivateCandidates: 0,
      privateObjectsForRetention: 0,
      legacyProtectedObjects: 0,
      recentObjectsSkipped: 0,
      unknownAgeObjectsSkipped: 0,
    };

    if (!this.storage.isConfigured() || this.reconciling) return result;
    this.reconciling = true;

    try {
      const orphanBefore = new Date(Date.now() - ORPHAN_OBJECT_GRACE_MS);

      for (const prefix of MANAGED_PREFIXES) {
        const page = await this.storage.listObjectsPage({
          prefix,
          continuationToken: this.reconciliationTokens.get(prefix),
          maxKeys: RECONCILIATION_PAGE_SIZE,
        });
        result.pagesScanned += 1;

        if (page.isTruncated) {
          if (!page.nextContinuationToken) throw new Error('S3 reconciliation page is missing its continuation token.');
          this.reconciliationTokens.set(prefix, page.nextContinuationToken);
        } else {
          this.reconciliationTokens.delete(prefix);
        }

        if (page.objects.length === 0) continue;
        result.objectsInspected += page.objects.length;

        const keys = page.objects.map((object) => object.key);
        const fileReferences = await this.db.select({
          stagingObjectKey: privateFiles.stagingObjectKey,
          objectKey: privateFiles.objectKey,
          status: privateFiles.status,
        }).from(privateFiles).where(or(
          inArray(privateFiles.stagingObjectKey, keys),
          inArray(privateFiles.objectKey, keys),
        ));

        const stagingStatuses = new Map<string, string>();
        const privateStatuses = new Map<string, string>();
        for (const file of fileReferences) {
          stagingStatuses.set(file.stagingObjectKey, file.status);
          if (file.objectKey) privateStatuses.set(file.objectKey, file.status);
        }

        let profileKeys = new Set<string>();
        let companyLogoKeys = new Set<string>();
        if (prefix === 'private/') {
          const [profiles, companyLogos] = await Promise.all([
            this.db.select({ objectKey: candidateProfiles.resumeObjectKey })
              .from(candidateProfiles)
              .where(inArray(candidateProfiles.resumeObjectKey, keys)),
            this.db.select({ objectKey: companies.logoObjectKey })
              .from(companies)
              .where(inArray(companies.logoObjectKey, keys)),
          ]);
          profileKeys = new Set(profiles.flatMap((row) => row.objectKey ? [row.objectKey] : []));
          companyLogoKeys = new Set(companyLogos.flatMap((row) => row.objectKey ? [row.objectKey] : []));
        }

        for (const object of page.objects) {
          if (!object.lastModified) {
            result.unknownAgeObjectsSkipped += 1;
            continue;
          }
          if (object.lastModified > orphanBefore) {
            result.recentObjectsSkipped += 1;
            continue;
          }

          if (prefix === 'staging/') {
            const status = stagingStatuses.get(object.key);
            if (!status) {
              result.orphanStagingCandidates += 1;
            } else if (status !== 'upload_pending') {
              result.staleStagingMetadataCandidates += 1;
            }
            continue;
          }

          const status = privateStatuses.get(object.key);
          const hasProfileOrCompanyReference = profileKeys.has(object.key) || companyLogoKeys.has(object.key);
          if (hasProfileOrCompanyReference) {
            // Explicit profile/company references always win over stale file metadata.
            if (!status) result.legacyProtectedObjects += 1;
          } else if (status === 'deleted' || status === 'rejected') {
            result.privateObjectsForRetention += 1;
          } else if (!status) {
            result.orphanPrivateCandidates += 1;
          }
        }
      }
    } finally {
      this.reconciling = false;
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
      const reconciliation = await this.reconcileObjectPageOnce();
      if (
        result.staleScansRecovered ||
        result.expiredUploadsRejected ||
        result.storageDeleteFailures ||
        reconciliation.orphanStagingCandidates ||
        reconciliation.staleStagingMetadataCandidates ||
        reconciliation.orphanPrivateCandidates ||
        reconciliation.privateObjectsForRetention ||
        reconciliation.legacyProtectedObjects
      ) {
        this.logger.log(
          `Private-file maintenance completed: staleScansRecovered=${result.staleScansRecovered}, ` +
          `expiredUploadsRejected=${result.expiredUploadsRejected}, ` +
          `stagingObjectsDeleted=${result.stagingObjectsDeleted}, ` +
          `storageDeleteFailures=${result.storageDeleteFailures}, ` +
          `reconciliationPages=${reconciliation.pagesScanned}, ` +
          `objectsInspected=${reconciliation.objectsInspected}, ` +
          `orphanStagingCandidates=${reconciliation.orphanStagingCandidates}, ` +
          `staleStagingMetadataCandidates=${reconciliation.staleStagingMetadataCandidates}, ` +
          `orphanPrivateCandidates=${reconciliation.orphanPrivateCandidates}, ` +
          `privateObjectsForRetention=${reconciliation.privateObjectsForRetention}, ` +
          `legacyProtectedObjects=${reconciliation.legacyProtectedObjects}, ` +
          `recentObjectsSkipped=${reconciliation.recentObjectsSkipped}, ` +
          `unknownAgeObjectsSkipped=${reconciliation.unknownAgeObjectsSkipped}. ` +
          'Reconciliation is read-only; no listed objects were deleted.',
        );
      }
    } catch {
      this.logger.error('Private-file maintenance failed; no files were activated or made publicly accessible.');
    } finally {
      this.scheduleNextRun();
    }
  }
}
