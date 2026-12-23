import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
  Inject,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  candidateProfiles,
  companies,
  auditLogs,
  privateFileMaintenanceState,
  privateFiles,
} from '../database/schema.js';
import { S3StorageService } from './s3-storage.service.js';

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STALE_SCAN_GRACE_MS = 10 * 60 * 1000;
const ORPHAN_OBJECT_GRACE_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 50;
const RECONCILIATION_PAGE_SIZE = 100;
const MAX_STAGING_ORPHAN_DELETES_PER_PAGE = 2;
const ADVISORY_LOCK_NAMESPACE = 1_312_902_467;
const MANAGED_PREFIXES = ['staging/', 'private/'] as const;

export type PrivateFileReconciliationResult = {
  pagesScanned: number;
  objectsInspected: number;
  orphanStagingCandidates: number;
  orphanStagingObjectsDeleted: number;
  orphanStagingDeleteFailures: number;
  orphanStagingRecheckSkipped: number;
  unsafeStagingKeysSkipped: number;
  staleStagingMetadataCandidates: number;
  orphanPrivateCandidates: number;
  privateObjectsForRetention: number;
  legacyProtectedObjects: number;
  recentObjectsSkipped: number;
  unknownAgeObjectsSkipped: number;
  prefixesSkippedBusy: number;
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
   * Read-only S3 reconciliation. Cursor updates and the page's DB snapshot
   * are committed together under a PostgreSQL advisory transaction lock.
   */
  async reconcileObjectPageOnce(): Promise<PrivateFileReconciliationResult> {
    const result: PrivateFileReconciliationResult = {
      pagesScanned: 0,
      objectsInspected: 0,
      orphanStagingCandidates: 0,
      orphanStagingObjectsDeleted: 0,
      orphanStagingDeleteFailures: 0,
      orphanStagingRecheckSkipped: 0,
      unsafeStagingKeysSkipped: 0,
      staleStagingMetadataCandidates: 0,
      orphanPrivateCandidates: 0,
      privateObjectsForRetention: 0,
      legacyProtectedObjects: 0,
      recentObjectsSkipped: 0,
      unknownAgeObjectsSkipped: 0,
      prefixesSkippedBusy: 0,
    };

    if (!this.storage.isConfigured() || this.reconciling) return result;
    this.reconciling = true;

    try {
      const orphanBefore = new Date(Date.now() - ORPHAN_OBJECT_GRACE_MS);

      for (const prefix of MANAGED_PREFIXES) {
        const pageResult = await this.db.transaction(async (tx) => {
          const lockKey = prefix === 'staging/' ? 1 : 2;
          const lockResult = await tx.execute(
            sql`SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCK_NAMESPACE}, ${lockKey}) AS locked`,
          );
          const lockRow = lockResult.rows[0] as { locked?: boolean } | undefined;
          if (!lockRow?.locked) return null;

          const [cursor] = await tx.select({
            continuationToken: privateFileMaintenanceState.continuationToken,
          }).from(privateFileMaintenanceState)
            .where(eq(privateFileMaintenanceState.prefix, prefix))
            .limit(1);

          let page;
          try {
            page = await this.storage.listObjectsPage({
              prefix,
              continuationToken: cursor?.continuationToken ?? undefined,
              maxKeys: RECONCILIATION_PAGE_SIZE,
            });
          } catch (error) {
            if (!cursor?.continuationToken || !this.isInvalidContinuationToken(error)) throw error;
            this.logger.warn(`S3 reconciliation cursor for ${prefix} was rejected; restarting that prefix from its first page.`);
            page = await this.storage.listObjectsPage({
              prefix,
              maxKeys: RECONCILIATION_PAGE_SIZE,
            });
          }

          const pageCounts = {
            objectsInspected: page.objects.length,
            orphanStagingCandidates: 0,
            orphanStagingObjectsDeleted: 0,
            orphanStagingDeleteFailures: 0,
            orphanStagingRecheckSkipped: 0,
            unsafeStagingKeysSkipped: 0,
            deferCursor: false,
            staleStagingMetadataCandidates: 0,
            orphanPrivateCandidates: 0,
            privateObjectsForRetention: 0,
            legacyProtectedObjects: 0,
            recentObjectsSkipped: 0,
            unknownAgeObjectsSkipped: 0,
          };

          if (page.objects.length > 0) {
            const keys = page.objects.map((object) => object.key);
            const fileReferences = await tx.select({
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
              const profiles = await tx.select({ objectKey: candidateProfiles.resumeObjectKey })
                .from(candidateProfiles)
                .where(inArray(candidateProfiles.resumeObjectKey, keys));
              const companyLogos = await tx.select({ objectKey: companies.logoObjectKey })
                .from(companies)
                .where(inArray(companies.logoObjectKey, keys));
              profileKeys = new Set(profiles.flatMap((row) => row.objectKey ? [row.objectKey] : []));
              companyLogoKeys = new Set(companyLogos.flatMap((row) => row.objectKey ? [row.objectKey] : []));
            }

            const orphanStagingKeys: typeof page.objects = [];
            for (const object of page.objects) {
              if (!object.lastModified || !Number.isFinite(object.lastModified.getTime())) {
                pageCounts.unknownAgeObjectsSkipped += 1;
                continue;
              }
              if (object.lastModified > orphanBefore) {
                pageCounts.recentObjectsSkipped += 1;
                continue;
              }

              if (prefix === 'staging/') {
                const status = stagingStatuses.get(object.key);
                if (!status) {
                  pageCounts.orphanStagingCandidates += 1;
                  if (this.isManagedStagingKey(object.key)) {
                    orphanStagingKeys.push(object);
                  } else {
                    pageCounts.unsafeStagingKeysSkipped += 1;
                  }
                } else if (status !== 'upload_pending') {
                  pageCounts.staleStagingMetadataCandidates += 1;
                }
                continue;
              }

              const status = privateStatuses.get(object.key);
              const hasProfileOrCompanyReference = profileKeys.has(object.key) || companyLogoKeys.has(object.key);
              if (hasProfileOrCompanyReference) {
                // Explicit profile/company references always win over stale file metadata.
                if (!status) pageCounts.legacyProtectedObjects += 1;
              } else if (status === 'deleted' || status === 'rejected') {
                pageCounts.privateObjectsForRetention += 1;
              } else if (!status) {
                pageCounts.orphanPrivateCandidates += 1;
              }
            }

            // Drain a bounded number of old, unreferenced staging objects while
            // holding the prefix advisory transaction lock. If more remain,
            // keep the durable cursor on this page for the next maintenance pass.
            const keysToDelete = orphanStagingKeys.slice(0, MAX_STAGING_ORPHAN_DELETES_PER_PAGE);
            for (const object of keysToDelete) {
              const currentReference = await tx.select({ id: privateFiles.id })
                .from(privateFiles)
                .where(eq(privateFiles.stagingObjectKey, object.key))
                .limit(1);
              if (currentReference.length > 0) {
                pageCounts.orphanStagingRecheckSkipped += 1;
                continue;
              }

              const keySha256 = createHash('sha256').update(object.key).digest('hex');
              // The intent audit must succeed before S3 deletion is attempted.
              await this.db.insert(auditLogs).values({
                action: 'storage.staging_orphan_delete_attempted',
                entityType: 'storage_object',
                entityId: null,
                metadata: {
                  prefix: 'staging/',
                  keySha256,
                  sizeBytes: object.size ?? null,
                  lastModified: object.lastModified?.toISOString() ?? null,
                },
              });

              try {
                await this.storage.deleteObject(object.key);
                pageCounts.orphanStagingObjectsDeleted += 1;
                try {
                  await this.db.insert(auditLogs).values({
                    action: 'storage.staging_orphan_deleted',
                    entityType: 'storage_object',
                    entityId: null,
                    metadata: { prefix: 'staging/', keySha256 },
                  });
                } catch {
                  this.logger.warn('A staging orphan was deleted but its completion audit could not be recorded.');
                }
              } catch {
                pageCounts.orphanStagingDeleteFailures += 1;
                await this.db.insert(auditLogs).values({
                  action: 'storage.staging_orphan_delete_failed',
                  entityType: 'storage_object',
                  entityId: null,
                  metadata: { prefix: 'staging/', keySha256 },
                });
              }
            }
            pageCounts.deferCursor = orphanStagingKeys.length > MAX_STAGING_ORPHAN_DELETES_PER_PAGE &&
              pageCounts.orphanStagingDeleteFailures === 0;
          }

          if (!pageCounts.deferCursor && page.isTruncated) {
            if (!page.nextContinuationToken) {
              throw new Error('S3 reconciliation page is missing its continuation token.');
            }
            await tx.insert(privateFileMaintenanceState).values({
              prefix,
              continuationToken: page.nextContinuationToken,
              updatedAt: new Date(),
            }).onConflictDoUpdate({
              target: privateFileMaintenanceState.prefix,
              set: {
                continuationToken: page.nextContinuationToken,
                updatedAt: new Date(),
              },
            });
          } else if (!pageCounts.deferCursor) {
            await tx.insert(privateFileMaintenanceState).values({
              prefix,
              continuationToken: null,
              updatedAt: new Date(),
            }).onConflictDoUpdate({
              target: privateFileMaintenanceState.prefix,
              set: {
                continuationToken: null,
                updatedAt: new Date(),
              },
            });
          }

          return pageCounts;
        });

        if (!pageResult) {
          result.prefixesSkippedBusy += 1;
          continue;
        }

        result.pagesScanned += 1;
        result.objectsInspected += pageResult.objectsInspected;
        result.orphanStagingCandidates += pageResult.orphanStagingCandidates;
        result.orphanStagingObjectsDeleted += pageResult.orphanStagingObjectsDeleted;
        result.orphanStagingDeleteFailures += pageResult.orphanStagingDeleteFailures;
        result.orphanStagingRecheckSkipped += pageResult.orphanStagingRecheckSkipped;
        result.unsafeStagingKeysSkipped += pageResult.unsafeStagingKeysSkipped;
        result.staleStagingMetadataCandidates += pageResult.staleStagingMetadataCandidates;
        result.orphanPrivateCandidates += pageResult.orphanPrivateCandidates;
        result.privateObjectsForRetention += pageResult.privateObjectsForRetention;
        result.legacyProtectedObjects += pageResult.legacyProtectedObjects;
        result.recentObjectsSkipped += pageResult.recentObjectsSkipped;
        result.unknownAgeObjectsSkipped += pageResult.unknownAgeObjectsSkipped;
      }
    } finally {
      this.reconciling = false;
    }

    return result;
  }

  private isInvalidContinuationToken(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false;
    const candidate = error as { name?: unknown; code?: unknown; Code?: unknown };
    const rawCode = candidate.name ?? candidate.code ?? candidate.Code;
    const code = typeof rawCode === 'string' ? rawCode : '';
    return code === 'InvalidToken' || code === 'InvalidArgument';
  }

  private isManagedStagingKey(key: string): boolean {
    return /^staging\/(?:candidate_resume|company_verification)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key);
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
        reconciliation.orphanStagingObjectsDeleted ||
        reconciliation.orphanStagingDeleteFailures ||
        reconciliation.staleStagingMetadataCandidates ||
        reconciliation.orphanPrivateCandidates ||
        reconciliation.privateObjectsForRetention ||
        reconciliation.legacyProtectedObjects ||
        reconciliation.prefixesSkippedBusy
      ) {
        this.logger.log(
          `Private-file maintenance completed: staleScansRecovered=${result.staleScansRecovered}, ` +
          `expiredUploadsRejected=${result.expiredUploadsRejected}, ` +
          `stagingObjectsDeleted=${result.stagingObjectsDeleted}, ` +
          `storageDeleteFailures=${result.storageDeleteFailures}, ` +
          `reconciliationPages=${reconciliation.pagesScanned}, ` +
          `objectsInspected=${reconciliation.objectsInspected}, ` +
          `orphanStagingCandidates=${reconciliation.orphanStagingCandidates}, ` +
          `orphanStagingObjectsDeleted=${reconciliation.orphanStagingObjectsDeleted}, ` +
          `orphanStagingDeleteFailures=${reconciliation.orphanStagingDeleteFailures}, ` +
          `staleStagingMetadataCandidates=${reconciliation.staleStagingMetadataCandidates}, ` +
          `orphanPrivateCandidates=${reconciliation.orphanPrivateCandidates}, ` +
          `privateObjectsForRetention=${reconciliation.privateObjectsForRetention}, ` +
          `legacyProtectedObjects=${reconciliation.legacyProtectedObjects}, ` +
          `recentObjectsSkipped=${reconciliation.recentObjectsSkipped}, ` +
          `unknownAgeObjectsSkipped=${reconciliation.unknownAgeObjectsSkipped}, ` +
          `prefixesSkippedBusy=${reconciliation.prefixesSkippedBusy}. ` +
          `orphanStagingRecheckSkipped=${reconciliation.orphanStagingRecheckSkipped}, ` +
          `unsafeStagingKeysSkipped=${reconciliation.unsafeStagingKeysSkipped}. ` +
          'Only old, unreferenced staging objects with valid Karban-generated keys are eligible for deletion; private objects are never deleted.',
        );
      }
    } catch {
      this.logger.error('Private-file maintenance failed; no files were activated or made publicly accessible.');
    } finally {
      this.scheduleNextRun();
    }
  }
}
