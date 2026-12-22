import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, notifications } from '../database/schema.js';
import { JobsMaintenanceService } from './jobs-maintenance.service.js';

function createHarness(dueRows: Array<Record<string, unknown>>, updatedRows: Array<Record<string, unknown>>) {
  const inserts: Array<{ table: unknown; values: unknown }> = [];
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        orderBy: vi.fn(() => ({
          for: vi.fn(() => ({ limit: vi.fn(async () => dueRows) })),
        })),
      })),
    })),
  }));
  const update = vi.fn(() => ({
    set: vi.fn(() => ({
      where: vi.fn(() => ({ returning: vi.fn(async () => updatedRows) })),
    })),
  }));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => { inserts.push({ table, values }); return Promise.resolve([]); }),
  }));
  const tx = { select, update, insert };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  return { db: { transaction } as unknown as KarbanDatabase, select, update, insert, inserts, transaction };
}

function config(values: Record<string, string>) {
  return { get: (key: string, fallback?: string) => values[key] ?? fallback } as never;
}

describe('JobsMaintenanceService expiry processing', () => {
  it('atomically expires due published non-demo jobs and writes notification plus audit', async () => {
    const expiresAt = new Date('2026-01-01T00:00:00.000Z');
    const job = { id: 'job-1', title: 'برنامه‌نویس', createdByUserId: 'employer-1', expiresAt };
    const harness = createHarness([job], [job]);
    const service = new JobsMaintenanceService(harness.db, config({ NODE_ENV: 'test', JOB_EXPIRY_BATCH_SIZE: '50' }));

    await expect(service.runOnce()).resolves.toEqual({ expiredJobs: 1, batches: 1 });

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.select).toHaveBeenCalledOnce();
    expect(harness.update).toHaveBeenCalledOnce();
    expect(harness.inserts).toHaveLength(2);
    expect(harness.inserts[0]).toMatchObject({
      table: notifications,
      values: { userId: 'employer-1', type: 'job_expired', data: { jobId: 'job-1' } },
    });
    expect(harness.inserts[1]).toMatchObject({
      table: auditLogs,
      values: { actorUserId: null, action: 'job.expired', entityType: 'job', entityId: 'job-1' },
    });
  });

  it('does not update or notify when there are no due jobs', async () => {
    const harness = createHarness([], []);
    const service = new JobsMaintenanceService(harness.db, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toEqual({ expiredJobs: 0, batches: 0 });
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('schedules automatically in production and stays disabled in development by default', () => {
    vi.useFakeTimers();
    const production = new JobsMaintenanceService(createHarness([], []).db, config({ NODE_ENV: 'production' }));
    const development = new JobsMaintenanceService(createHarness([], []).db, config({ NODE_ENV: 'development' }));

    production.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(1);
    production.onApplicationShutdown();
    expect(vi.getTimerCount()).toBe(0);
    production.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(0);
    development.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
