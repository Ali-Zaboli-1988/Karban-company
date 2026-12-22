import type { KarbanDatabase } from '../database/database.module.js';
import { savedSearches } from '../database/schema.js';
import { SavedSearchesMaintenanceService } from './saved-searches-maintenance.service.js';

function createHarness(options: {
  claimed?: Array<Record<string, unknown>>;
  stillEnabled?: boolean;
  matches?: Array<Record<string, unknown>>;
  emailError?: Error;
} = {}) {
  const transactionUpdates: unknown[] = [];
  const dbUpdates: unknown[] = [];
  const txSelect = vi.fn(() => ({
    from: vi.fn(() => ({
      innerJoin: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(() => ({
              for: vi.fn(() => ({ limit: vi.fn(async () => options.claimed ?? []) })),
            })),
          })),
        })),
      })),
    })),
  }));
  const txUpdate = vi.fn(() => ({
    set: vi.fn((values: unknown) => {
      transactionUpdates.push(values);
      return { where: vi.fn(async () => []) };
    }),
  }));
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback({ select: txSelect, update: txUpdate }));
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      innerJoin: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          where: vi.fn(() => ({ limit: vi.fn(async () => options.stillEnabled === false ? [] : [{ id: 'search-1' }]) })),
        })),
      })),
    })),
  }));
  const update = vi.fn(() => ({
    set: vi.fn((values: unknown) => {
      dbUpdates.push(values);
      return { where: vi.fn(async () => []) };
    }),
  }));
  const jobs = { findNewMatches: vi.fn(async () => options.matches ?? []) };
  const email = {
    sendSavedSearchMatches: vi.fn(async () => {
      if (options.emailError) throw options.emailError;
    }),
  };
  return {
    db: { transaction, select, update } as unknown as KarbanDatabase,
    transaction,
    txSelect,
    txUpdate,
    transactionUpdates,
    select,
    update,
    dbUpdates,
    jobs,
    email,
  };
}

function config(values: Record<string, string>) {
  return { get: (key: string, fallback?: string) => values[key] ?? fallback } as never;
}

const savedSearch = {
  id: 'search-1',
  name: 'React تهران',
  filters: { q: 'React', city: 'تهران' },
  lastNotifiedAt: new Date('2026-01-01T00:00:00.000Z'),
  lastNotifiedJobId: null,
  email: 'candidate@example.com',
  emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('SavedSearchesMaintenanceService', () => {
  it('sends a digest and advances the checked-through cursor after successful delivery', async () => {
    const job = { id: 'job-1', title: 'React', slug: 'react', city: 'تهران', companyName: 'شرکت نمونه', publishedAt: new Date('2026-01-02T00:00:00.000Z') };
    const harness = createHarness({ claimed: [savedSearch], matches: [job] });
    const service = new SavedSearchesMaintenanceService(
      harness.db,
      harness.jobs as never,
      harness.email as never,
      config({ NODE_ENV: 'test' }),
    );

    await expect(service.runOnce()).resolves.toMatchObject({ processed: 1, emailsSent: 1, skipped: 0, failed: 0 });
    expect(harness.jobs.findNewMatches).toHaveBeenCalledWith(
      savedSearch.filters, savedSearch.lastNotifiedAt, expect.any(Date), null, 21,
    );
    expect(harness.email.sendSavedSearchMatches).toHaveBeenCalledWith(
      savedSearch.email, savedSearch.name, savedSearch.filters, [job],
    );
    expect(harness.dbUpdates[0]).toMatchObject({
      lastNotifiedAt: expect.any(Date),
      lastNotifiedJobId: null,
      notificationLeaseUntil: null,
    });
    expect(harness.txUpdate).toHaveBeenCalledWith(savedSearches);
    expect(harness.transactionUpdates[0]).toMatchObject({ notificationLeaseUntil: expect.any(Date) });
  });

  it('uses the last delivered job as a stable cursor when more than one email batch exists', async () => {
    const matches = Array.from({ length: 21 }, (_, index) => ({
      id: `job-${index + 1}`,
      title: `Job ${index + 1}`,
      slug: `job-${index + 1}`,
      city: 'تهران',
      companyName: 'شرکت نمونه',
      publishedAt: new Date(`2026-01-02T00:00:${String(index).padStart(2, '0')}.000Z`),
    }));
    const harness = createHarness({ claimed: [savedSearch], matches });
    const service = new SavedSearchesMaintenanceService(harness.db, harness.jobs as never, harness.email as never, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toMatchObject({ processed: 1, emailsSent: 1 });
    expect(harness.email.sendSavedSearchMatches).toHaveBeenCalledWith(
      savedSearch.email, savedSearch.name, savedSearch.filters, matches.slice(0, 20),
    );
    expect(harness.dbUpdates[0]).toMatchObject({
      lastNotifiedAt: matches[19]?.publishedAt,
      lastNotifiedJobId: 'job-20',
      notificationLeaseUntil: null,
    });
  });

  it('advances the checked-through time when no matching jobs exist', async () => {
    const harness = createHarness({ claimed: [savedSearch], matches: [] });
    const service = new SavedSearchesMaintenanceService(harness.db, harness.jobs as never, harness.email as never, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toMatchObject({ processed: 1, emailsSent: 0, skipped: 0, failed: 0 });
    expect(harness.email.sendSavedSearchMatches).not.toHaveBeenCalled();
    expect(harness.dbUpdates[0]).toMatchObject({
      lastNotifiedAt: expect.any(Date), lastNotifiedJobId: null, notificationLeaseUntil: null,
    });
  });

  it('advances past old matches without sending when the account email is unverified', async () => {
    const harness = createHarness({ claimed: [{ ...savedSearch, emailVerifiedAt: null }] });
    const service = new SavedSearchesMaintenanceService(harness.db, harness.jobs as never, harness.email as never, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toMatchObject({ processed: 0, emailsSent: 0, skipped: 1, failed: 0 });
    expect(harness.jobs.findNewMatches).not.toHaveBeenCalled();
    expect(harness.email.sendSavedSearchMatches).not.toHaveBeenCalled();
    expect(harness.dbUpdates[0]).toMatchObject({ lastNotifiedAt: expect.any(Date), lastNotifiedJobId: null });
  });

  it('releases the lease and preserves the cursor when email delivery fails', async () => {
    const harness = createHarness({ claimed: [savedSearch], matches: [{ id: 'job-1', publishedAt: new Date() }], emailError: new Error('SMTP unavailable') });
    const service = new SavedSearchesMaintenanceService(harness.db, harness.jobs as never, harness.email as never, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toMatchObject({ processed: 0, emailsSent: 0, failed: 1 });
    expect(harness.dbUpdates[0]).toEqual({ notificationLeaseUntil: null, updatedAt: expect.any(Date) });
  });

  it('does not send after the user disables or deletes a claimed search', async () => {
    const harness = createHarness({ claimed: [savedSearch], stillEnabled: false, matches: [{ id: 'job-1' }] });
    const service = new SavedSearchesMaintenanceService(harness.db, harness.jobs as never, harness.email as never, config({ NODE_ENV: 'test' }));

    await expect(service.runOnce()).resolves.toMatchObject({ skipped: 1, emailsSent: 0 });
    expect(harness.email.sendSavedSearchMatches).not.toHaveBeenCalled();
    expect(harness.update).not.toHaveBeenCalled();
  });

  it('schedules in production by default and remains stopped after shutdown', () => {
    vi.useFakeTimers();
    const harness = createHarness();
    const service = new SavedSearchesMaintenanceService(harness.db, harness.jobs as never, harness.email as never, config({ NODE_ENV: 'production' }));

    service.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(1);
    service.onApplicationShutdown();
    service.onApplicationBootstrap();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });
});
