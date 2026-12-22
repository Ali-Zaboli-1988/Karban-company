import type { KarbanDatabase } from '../database/database.module.js';
import {
  emailVerificationTokens,
  mfaLoginChallenges,
  refreshSessions,
} from '../database/schema.js';
import { AuthMaintenanceService } from './auth-maintenance.service.js';

function createHarness(selectRows: Array<Array<{ id: string }>>) {
  const deletes: Array<{ table: unknown; ids: unknown }> = [];
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        orderBy: vi.fn(() => ({
          for: vi.fn(() => ({ limit: vi.fn(async () => selectRows.shift() ?? []) })),
        })),
      })),
    })),
  }));
  const deleteFn = vi.fn((table: unknown) => ({
    where: vi.fn((ids: unknown) => { deletes.push({ table, ids }); return Promise.resolve([]); }),
  }));
  const tx = { select, delete: deleteFn };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  return { db: { transaction } as unknown as KarbanDatabase, select, deleteFn, deletes, transaction };
}

function config(values: Record<string, string>) {
  return { get: (key: string, fallback?: string) => values[key] ?? fallback } as never;
}

describe('AuthMaintenanceService retention cleanup', () => {
  it('removes only records whose expiry is older than the configured retention window', async () => {
    const harness = createHarness([
      [{ id: 'session-1' }],
      [{ id: 'verify-1' }, { id: 'verify-2' }],
      [],
      [{ id: 'mfa-1' }],
    ]);
    const service = new AuthMaintenanceService(harness.db, config({
      NODE_ENV: 'test', AUTH_TOKEN_RETENTION_DAYS: '30', AUTH_TOKEN_CLEANUP_BATCH_SIZE: '500',
    }));

    await expect(service.runOnce()).resolves.toEqual({
      refreshSessions: 1,
      emailVerificationTokens: 2,
      passwordResetTokens: 0,
      mfaLoginChallenges: 1,
    });

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.select).toHaveBeenCalledTimes(4);
    expect(harness.deleteFn).toHaveBeenCalledTimes(3);
    expect(harness.deletes.map((item) => item.table)).toEqual([
      refreshSessions, emailVerificationTokens, mfaLoginChallenges,
    ]);
  });

  it('does not issue deletes when no expired records qualify', async () => {
    const harness = createHarness([[], [], [], []]);
    const service = new AuthMaintenanceService(harness.db, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toEqual({
      refreshSessions: 0,
      emailVerificationTokens: 0,
      passwordResetTokens: 0,
      mfaLoginChallenges: 0,
    });
    expect(harness.deleteFn).not.toHaveBeenCalled();
  });

  it('schedules in production by default and can be explicitly disabled', () => {
    vi.useFakeTimers();
    const db = createHarness([[], [], [], []]).db;
    const production = new AuthMaintenanceService(db, config({ NODE_ENV: 'production' }));
    const disabled = new AuthMaintenanceService(db, config({ NODE_ENV: 'production', AUTH_TOKEN_CLEANUP_ENABLED: 'false' }));

    production.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(1);
    production.onApplicationShutdown();
    production.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(0);
    disabled.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
