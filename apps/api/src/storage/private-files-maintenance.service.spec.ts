import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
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
    deleteObject: vi.fn(async () => {
      if (options.deleteFails) throw new Error('storage unavailable');
    }),
  } as unknown as S3StorageService & {
    isConfigured: ReturnType<typeof vi.fn>;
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
