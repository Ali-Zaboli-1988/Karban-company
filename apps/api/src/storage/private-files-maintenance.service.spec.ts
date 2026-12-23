import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
import {
  candidateProfiles,
  companies,
  privateFileMaintenanceState,
  privateFiles,
} from '../database/schema.js';
import { PrivateFilesMaintenanceService } from './private-files-maintenance.service.js';
import { S3StorageService } from './s3-storage.service.js';

type MaintenanceRows = {
  stale?: Array<{ id: string }>;
  expired?: Array<{ id: string; stagingObjectKey: string }>;
  updateResults?: Array<Array<{ id: string; stagingObjectKey?: string }>>;
};

function createDatabase(rows: MaintenanceRows = {}) {
  const selectResults = [rows.stale ?? [], rows.expired ?? []];
  const updateResults = [...(rows.updateResults ?? [])];

  const db = {
    select: vi.fn(() => {
      const query = {
        from: vi.fn(() => query),
        where: vi.fn(() => query),
        orderBy: vi.fn(() => query),
        limit: vi.fn(async () => selectResults.shift() ?? []),
      };
      return query;
    }),
    update: vi.fn(() => {
      const query = {
        set: vi.fn(() => query),
        where: vi.fn(() => query),
        returning: vi.fn(async () => updateResults.shift() ?? []),
      };
      return query;
    }),
  };

  return db;
}

function config(values: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as ConfigService;
}

function storage(options: { configured?: boolean; deleteFails?: boolean } = {}) {
  return {
    isConfigured: vi.fn(() => options.configured ?? true),
    listObjectsPage: vi.fn(async () => ({ objects: [], isTruncated: false })),
    deleteObject: vi.fn(async () => {
      if (options.deleteFails) throw new Error('storage unavailable');
    }),
  } as unknown as S3StorageService & {
    isConfigured: ReturnType<typeof vi.fn>;
    listObjectsPage: ReturnType<typeof vi.fn>;
    deleteObject: ReturnType<typeof vi.fn>;
  };
}

describe('PrivateFilesMaintenanceService', () => {
  it('recovers stale scans and rejects only expired upload intents', async () => {
    const db = createDatabase({
      stale: [{ id: 'stale-scan' }],
      expired: [{ id: 'expired-upload', stagingObjectKey: 'staging/file-a' }],
      updateResults: [
        [{ id: 'stale-scan' }],
        [{ id: 'expired-upload', stagingObjectKey: 'staging/file-a' }],
      ],
    });
    const objectStorage = storage();
    const service = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config(),
    );

    const result = await service.runOnce();

    expect(result).toEqual({
      staleScansRecovered: 1,
      expiredUploadsRejected: 1,
      stagingObjectsDeleted: 1,
      storageDeleteFailures: 0,
    });
    expect(objectStorage.deleteObject).toHaveBeenCalledWith('staging/file-a');
    expect(db.update).toHaveBeenCalledTimes(2);
  });

  it('does not delete an upload when its conditional expiry update loses a race', async () => {
    const db = createDatabase({
      expired: [{ id: 'raced-upload', stagingObjectKey: 'staging/file-b' }],
      updateResults: [[]],
    });
    const objectStorage = storage();
    const service = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config(),
    );

    const result = await service.runOnce();

    expect(result.expiredUploadsRejected).toBe(0);
    expect(objectStorage.deleteObject).not.toHaveBeenCalled();
  });

  it('records a storage deletion failure without making the upload eligible', async () => {
    const db = createDatabase({
      expired: [{ id: 'expired-upload', stagingObjectKey: 'staging/file-c' }],
      updateResults: [[{ id: 'expired-upload', stagingObjectKey: 'staging/file-c' }]],
    });
    const objectStorage = storage({ deleteFails: true });
    const service = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config(),
    );

    const result = await service.runOnce();

    expect(result.expiredUploadsRejected).toBe(1);
    expect(result.stagingObjectsDeleted).toBe(0);
    expect(result.storageDeleteFailures).toBe(1);
  });

  it('does not touch the database when object storage is not configured', async () => {
    const db = createDatabase();
    const objectStorage = storage({ configured: false });
    const service = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config(),
    );

    await expect(service.runOnce()).resolves.toEqual({
      staleScansRecovered: 0,
      expiredUploadsRejected: 0,
      stagingObjectsDeleted: 0,
      storageDeleteFailures: 0,
    });
    expect(db.select).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it('inspects managed S3 prefixes and protects DB, active resume, and company logo references', async () => {
    const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const recentDate = new Date();
    const stagingObjects = [
      { key: 'staging/orphan-old', lastModified: oldDate, size: 100 },
      { key: 'staging/pending-old', lastModified: oldDate, size: 100 },
      { key: 'staging/completed-old', lastModified: oldDate, size: 100 },
      { key: 'staging/recent-orphan', lastModified: recentDate, size: 100 },
      { key: 'staging/unknown-date', size: 100 },
    ];
    const privateObjects = [
      { key: 'private/orphan-old', lastModified: oldDate, size: 100 },
      { key: 'private/active-row', lastModified: oldDate, size: 100 },
      { key: 'private/deleted-row', lastModified: oldDate, size: 100 },
      { key: 'private/deleted-but-current-resume', lastModified: oldDate, size: 100 },
      { key: 'private/legacy-resume', lastModified: oldDate, size: 100 },
      { key: 'private/legacy-logo', lastModified: oldDate, size: 100 },
      { key: 'private/recent-orphan', lastModified: recentDate, size: 100 },
    ];

    const rowsByTable = new Map<unknown, unknown[]>([
      [privateFiles, [
        { stagingObjectKey: 'staging/pending-old', objectKey: null, status: 'upload_pending' },
        { stagingObjectKey: 'staging/completed-old', objectKey: 'private/active-row', status: 'approved' },
        { stagingObjectKey: 'staging/other', objectKey: 'private/deleted-row', status: 'deleted' },
        { stagingObjectKey: 'staging/old', objectKey: 'private/deleted-but-current-resume', status: 'deleted' },
      ]],
      [candidateProfiles, [
        { objectKey: 'private/legacy-resume' },
        { objectKey: 'private/deleted-but-current-resume' },
      ]],
      [companies, [{ objectKey: 'private/legacy-logo' }]],
    ]);
    const persistentCursors = new Map<string, string | null>();
    let activePrefix: 'staging/' | 'private/' = 'staging/';
    const db = {
      transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          execute: vi.fn(async (query: { params?: unknown[] }) => {
            const lockKey = Number(query.params?.[0] ?? 1);
            activePrefix = lockKey === 1 ? 'staging/' : 'private/';
            return { rows: [{ locked: true }] };
          }),
          select: vi.fn(() => ({
            from: (table: unknown) => table === privateFileMaintenanceState
              ? {
                where: () => ({
                  limit: async () => {
                    const token = persistentCursors.get(activePrefix);
                    return token === undefined ? [] : [{ continuationToken: token }];
                  },
                }),
              }
              : {
                where: async () => rowsByTable.get(table) ?? [],
              },
          })),
          insert: vi.fn(() => ({
            values: (values: { prefix: string; continuationToken: string | null }) => ({
              onConflictDoUpdate: async () => {
                persistentCursors.set(values.prefix, values.continuationToken);
              },
            }),
          })),
        };
        return callback(tx);
      }),
    };

    const listObjectsPage = vi.fn(async (input: {
      prefix: 'staging/' | 'private/';
      continuationToken?: string;
    }) => input.prefix === 'staging/'
      ? { objects: stagingObjects, isTruncated: true, nextContinuationToken: 'staging-next-page' }
      : { objects: privateObjects, isTruncated: false });
    const deleteObject = vi.fn(async () => undefined);
    const objectStorage = {
      isConfigured: vi.fn(() => true),
      listObjectsPage,
      deleteObject,
    } as unknown as S3StorageService;
    const service = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config(),
    );

    const result = await service.reconcileObjectPageOnce();

    expect(result).toEqual({
      pagesScanned: 2,
      objectsInspected: 12,
      orphanStagingCandidates: 1,
      orphanStagingObjectsDeleted: 0,
      orphanStagingDeleteFailures: 0,
      orphanStagingRecheckSkipped: 0,
      unsafeStagingKeysSkipped: 1,
      staleStagingMetadataCandidates: 1,
      orphanPrivateCandidates: 1,
      privateObjectsForRetention: 1,
      legacyProtectedObjects: 2,
      recentObjectsSkipped: 2,
      unknownAgeObjectsSkipped: 1,
      prefixesSkippedBusy: 0,
    });
    expect(deleteObject).not.toHaveBeenCalled();
    expect(persistentCursors.get('staging/')).toBe('staging-next-page');
    expect(persistentCursors.get('private/')).toBeNull();

    // Simulate an API restart: the next service instance reads the saved
    // continuation token from the durable state table.
    const restartedService = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config(),
    );
    await restartedService.reconcileObjectPageOnce();
    expect(listObjectsPage.mock.calls[2]?.[0]).toMatchObject({
      prefix: 'staging/',
      continuationToken: 'staging-next-page',
    });
  });

  it('defaults to production-only scheduling and supports an explicit development override', () => {
    const db = createDatabase();
    const objectStorage = storage();
    const disabled = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config({ NODE_ENV: 'development' }),
    );
    const enabledInProduction = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config({ NODE_ENV: 'production' }),
    );
    const enabledInDevelopment = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      objectStorage,
      config({ NODE_ENV: 'development', PRIVATE_FILE_MAINTENANCE_ENABLED: 'true' }),
    );

    disabled.onApplicationBootstrap();
    expect((disabled as unknown as { timer?: ReturnType<typeof setTimeout> }).timer).toBeUndefined();

    enabledInProduction.onApplicationBootstrap();
    expect((enabledInProduction as unknown as { timer?: ReturnType<typeof setTimeout> }).timer).toBeDefined();
    enabledInProduction.onApplicationShutdown();

    enabledInDevelopment.onApplicationBootstrap();
    expect((enabledInDevelopment as unknown as { timer?: ReturnType<typeof setTimeout> }).timer).toBeDefined();
    enabledInDevelopment.onApplicationShutdown();
  });
});
