import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
import { privateFileMaintenanceState } from '../database/schema.js';
import { PrivateFilesMaintenanceService } from './private-files-maintenance.service.js';
import { S3StorageService } from './s3-storage.service.js';

const ownerId = '11111111-1111-4111-8111-111111111111';
const fileId = '22222222-2222-4222-8222-222222222222';
const orphanKey = `staging/candidate_resume/${ownerId}/${fileId}`;
const oldDate = new Date(Date.now() - 48 * 60 * 60 * 1000);

function config(): ConfigService {
  return { get: (_key: string, fallback?: string) => fallback } as ConfigService;
}

function createHarness(options: {
  referenceOnRecheck?: boolean;
  failIntentAudit?: boolean;
  deleteFails?: boolean;
  failCompletionAudit?: boolean;
  objects?: Array<{ key: string; lastModified?: Date; size?: number }>;
  privateObjects?: Array<{ key: string; lastModified?: Date; size?: number }>;
} = {}) {
  const events: string[] = [];
  const cursorUpdates: Array<{ prefix: string; continuationToken: string | null }> = [];
  let privateFileSelects = 0;
  const db = {
    insert: vi.fn(() => ({
      values: (value: { action?: string }) => {
        if (value.action === 'storage.staging_orphan_delete_attempted') {
          events.push('audit-attempt');
          if (options.failIntentAudit) throw new Error('audit unavailable');
        } else if (value.action === 'storage.staging_orphan_deleted') {
          if (options.failCompletionAudit) throw new Error('completion audit unavailable');
          events.push('audit-success');
        } else if (value.action === 'storage.staging_orphan_delete_failed') {
          events.push('audit-failure');
        }
        return Promise.resolve();
      },
    })),
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        execute: vi.fn(async (_query: { params?: unknown[] }) => {
          return { rows: [{ locked: true }] };
        }),
        select: vi.fn(() => ({
          from: (table: unknown) => table === privateFileMaintenanceState
            ? { where: () => ({ limit: async () => [] }) }
            : {
              where: () => {
                privateFileSelects += 1;
                const promise = Promise.resolve([]) as Promise<unknown[]> & { limit?: () => Promise<unknown[]> };
                promise.limit = async () => options.referenceOnRecheck && privateFileSelects > 1
                  ? [{ id: 'late-reference' }]
                  : [];
                return promise;
              },
            },
        })),
        insert: vi.fn(() => ({
          values: (value: { prefix?: string; continuationToken?: string | null }) => ({
            onConflictDoUpdate: async () => {
              if (value.prefix) cursorUpdates.push({ prefix: value.prefix, continuationToken: value.continuationToken ?? null });
            },
          }),
        })),
      };
      return callback(tx);
    }),
  };
  const listObjectsPage = vi.fn(async ({ prefix }: { prefix: 'staging/' | 'private/' }) => ({
    objects: prefix === 'staging/'
      ? (options.objects ?? [{ key: orphanKey, lastModified: oldDate, size: 321 }])
      : (options.privateObjects ?? []),
    isTruncated: prefix === 'staging/' && (options.objects?.length ?? 0) > 2,
    ...(prefix === 'staging/' && (options.objects?.length ?? 0) > 2
      ? { nextContinuationToken: 'staging-page-2' }
      : {}),
  }));
  const deleteObject = vi.fn(async () => {
    events.push('s3-delete');
    if (options.deleteFails) throw new Error('provider unavailable');
  });
  const storage = {
    isConfigured: vi.fn(() => true),
    listObjectsPage,
    deleteObject,
  } as unknown as S3StorageService;
  const service = new PrivateFilesMaintenanceService(
    db as unknown as KarbanDatabase,
    storage,
    config(),
  );
  return { service, deleteObject, events, listObjectsPage, cursorUpdates };
}

describe('PrivateFilesMaintenanceService staging orphan cleanup', () => {
  it('deletes only old UUID-shaped staging orphans after a durable intent audit', async () => {
    const harness = createHarness();
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingCandidates).toBe(1);
    expect(result.orphanStagingObjectsDeleted).toBe(1);
    expect(result.orphanStagingDeleteFailures).toBe(0);
    expect(harness.events).toEqual(['audit-attempt', 's3-delete', 'audit-success']);
    expect(harness.deleteObject).toHaveBeenCalledTimes(1);
    expect(harness.deleteObject).toHaveBeenCalledWith(orphanKey);
    expect(harness.listObjectsPage).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'staging/' }));
    expect(harness.listObjectsPage).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'private/' }));
  });

  it('fails closed when the pre-delete audit cannot be written', async () => {
    const harness = createHarness({ failIntentAudit: true });

    await expect(harness.service.reconcileObjectPageOnce()).rejects.toThrow('audit unavailable');
    expect(harness.deleteObject).not.toHaveBeenCalled();
    expect(harness.events).toEqual(['audit-attempt']);
  });

  it('keeps the committed intent audit if the completion audit fails', async () => {
    const harness = createHarness({ failCompletionAudit: true });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingObjectsDeleted).toBe(1);
    expect(harness.deleteObject).toHaveBeenCalledTimes(1);
    expect(harness.events).toEqual(['audit-attempt', 's3-delete']);
  });

  it('never deletes private-prefix objects and caps staging deletes per page', async () => {
    const secondKey = `staging/company_verification/${ownerId}/33333333-3333-4333-8333-333333333333`;
    const thirdKey = `staging/candidate_resume/${ownerId}/44444444-4444-4444-8444-444444444444`;
    const harness = createHarness({
      objects: [
        { key: orphanKey, lastModified: oldDate },
        { key: secondKey, lastModified: oldDate },
        { key: thirdKey, lastModified: oldDate },
      ],
      privateObjects: [{ key: 'private/old-orphan', lastModified: oldDate }],
    });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingObjectsDeleted).toBe(2);
    expect(result.orphanPrivateCandidates).toBe(1);
    expect(harness.deleteObject).toHaveBeenCalledTimes(2);
    expect(harness.deleteObject.mock.calls.every(([key]) => key.startsWith('staging/'))).toBe(true);
    expect(harness.cursorUpdates.some((cursor) => cursor.prefix === 'staging/')).toBe(false);
  });

  it('advances past a page after delete failures so failed keys cannot starve later objects', async () => {
    const secondKey = `staging/company_verification/${ownerId}/33333333-3333-4333-8333-333333333333`;
    const thirdKey = `staging/candidate_resume/${ownerId}/44444444-4444-4444-8444-444444444444`;
    const harness = createHarness({
      deleteFails: true,
      objects: [
        { key: orphanKey, lastModified: oldDate },
        { key: secondKey, lastModified: oldDate },
        { key: thirdKey, lastModified: oldDate },
      ],
    });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingDeleteFailures).toBe(2);
    expect(harness.deleteObject).toHaveBeenCalledTimes(2);
    expect(harness.cursorUpdates).toContainEqual({ prefix: 'staging/', continuationToken: 'staging-page-2' });
  });

  it('rechecks the exact DB key immediately before deletion', async () => {
    const harness = createHarness({ referenceOnRecheck: true });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingRecheckSkipped).toBe(1);
    expect(harness.deleteObject).not.toHaveBeenCalled();
    expect(harness.events).toEqual([]);
  });

  it('records provider failure and never attempts deletion outside staging', async () => {
    const harness = createHarness({ deleteFails: true });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingDeleteFailures).toBe(1);
    expect(harness.events).toEqual(['audit-attempt', 's3-delete', 'audit-failure']);
    expect(harness.deleteObject).toHaveBeenCalledTimes(1);
    expect(harness.deleteObject.mock.calls[0]?.[0]).toMatch(/^staging\//);
  });

  it('skips invalid object timestamps rather than treating them as old', async () => {
    const harness = createHarness({ objects: [{ key: orphanKey, lastModified: new Date('invalid') }] });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.unknownAgeObjectsSkipped).toBe(1);
    expect(harness.deleteObject).not.toHaveBeenCalled();
  });

  it('refuses malformed staging keys even when they are old and unreferenced', async () => {
    const harness = createHarness({ objects: [{ key: 'staging/untrusted/key', lastModified: oldDate }] });
    const result = await harness.service.reconcileObjectPageOnce();

    expect(result.orphanStagingCandidates).toBe(1);
    expect(result.unsafeStagingKeysSkipped).toBe(1);
    expect(harness.deleteObject).not.toHaveBeenCalled();
  });
});
