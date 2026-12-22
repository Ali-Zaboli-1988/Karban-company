import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
import { privateFileMaintenanceState } from '../database/schema.js';
import { PrivateFilesMaintenanceService } from './private-files-maintenance.service.js';
import { S3StorageService } from './s3-storage.service.js';

describe('PrivateFilesMaintenanceService durable cursor recovery', () => {
  it('restarts a prefix from its first page when the provider rejects a persisted continuation token', async () => {
    const cursors = new Map<string, string | null>([
      ['staging/', 'expired-token'],
      ['private/', null],
    ]);
    let activePrefix: 'staging/' | 'private/' = 'staging/';
    const db = {
      transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          execute: vi.fn(async (query: { params?: unknown[] }) => {
            activePrefix = Number(query.params?.[0] ?? 1) === 1 ? 'staging/' : 'private/';
            return { rows: [{ locked: true }] };
          }),
          select: vi.fn(() => ({
            from: (table: unknown) => ({
              where: () => ({
                limit: async () => {
                  if (table !== privateFileMaintenanceState) return [];
                  const token = cursors.get(activePrefix);
                  return token === undefined ? [] : [{ continuationToken: token }];
                },
              }),
            }),
          })),
          insert: vi.fn(() => ({
            values: (values: { prefix: string; continuationToken: string | null }) => ({
              onConflictDoUpdate: async () => {
                cursors.set(values.prefix, values.continuationToken);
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
    }) => {
      if (input.prefix === 'staging/' && input.continuationToken === 'expired-token') {
        throw Object.assign(new Error('Invalid continuation token'), { name: 'InvalidToken' });
      }
      return { objects: [], isTruncated: false };
    });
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

    expect(result.pagesScanned).toBe(2);
    expect(listObjectsPage).toHaveBeenCalledTimes(3);
    expect(listObjectsPage.mock.calls[0]?.[0]).toMatchObject({
      prefix: 'staging/',
      continuationToken: 'expired-token',
    });
    expect(listObjectsPage.mock.calls[1]?.[0]).toMatchObject({
      prefix: 'staging/',
    });
    expect(listObjectsPage.mock.calls[1]?.[0].continuationToken).toBeUndefined();
    expect(cursors.get('staging/')).toBeNull();
  });
});
