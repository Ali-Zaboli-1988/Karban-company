import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
import { PrivateFilesMaintenanceService } from './private-files-maintenance.service.js';
import { S3StorageService } from './s3-storage.service.js';

describe('PrivateFilesMaintenanceService distributed reconciliation lock', () => {
  it('skips a prefix held by another API replica without listing or advancing its cursor', async () => {
    const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        execute: vi.fn(async () => ({ rows: [{ locked: false }] })),
      };
      return callback(tx);
    });
    const db = { transaction };
    const listObjectsPage = vi.fn();
    const storage = {
      isConfigured: vi.fn(() => true),
      listObjectsPage,
    } as unknown as S3StorageService;
    const config = {
      get: (_key: string, fallback?: string) => fallback,
    } as ConfigService;
    const service = new PrivateFilesMaintenanceService(
      db as unknown as KarbanDatabase,
      storage,
      config,
    );

    const result = await service.reconcileObjectPageOnce();

    expect(result.pagesScanned).toBe(0);
    expect(result.prefixesSkippedBusy).toBe(2);
    expect(listObjectsPage).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(2);
  });
});
