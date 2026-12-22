import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { savedSearches } from '../database/schema.js';
import { SavedSearchesService } from './saved-searches.service.js';

function createHarness(options: {
  existing?: unknown[];
  updated?: unknown[];
  deleted?: unknown[];
} = {}) {
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => options.existing ?? []),
        orderBy: vi.fn(async () => options.existing ?? []),
      })),
    })),
  }));
  const updateValues: unknown[] = [];
  const update = vi.fn(() => ({
    set: vi.fn((values: unknown) => {
      updateValues.push(values);
      return { where: vi.fn(() => ({ returning: vi.fn(async () => options.updated ?? []) })) };
    }),
  }));
  const deleteFn = vi.fn(() => ({
    where: vi.fn(() => ({ returning: vi.fn(async () => options.deleted ?? []) })),
  }));
  return {
    db: { select, update, delete: deleteFn } as unknown as KarbanDatabase,
    select,
    update,
    updateValues,
    deleteFn,
  };
}

function createInsertHarness(inserted: unknown[] = [], total = 0) {
  const insertValues = vi.fn(() => ({
    onConflictDoNothing: vi.fn(() => ({ returning: vi.fn(async () => inserted) })),
  }));
  const insert = vi.fn(() => ({ values: insertValues }));
  const select = vi.fn()
    .mockImplementationOnce(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ for: vi.fn(() => ({ limit: vi.fn(async () => [{ id: 'candidate-1' }]) })) })),
      })),
    }))
    .mockImplementationOnce(() => ({
      from: vi.fn(() => ({ where: vi.fn(async () => [{ total }]) })),
    }));
  const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({ select, insert }));
  return {
    db: { transaction } as unknown as KarbanDatabase,
    transaction,
    select,
    insert,
    insertValues,
  };
}

describe('SavedSearchesService', () => {
  it('normalizes filters and creates an email-enabled search with a fresh notification cursor', async () => {
    const created = { id: 'search-1', name: 'React تهران', emailEnabled: true };
    const harness = createInsertHarness([created]);
    const service = new SavedSearchesService(harness.db);

    await expect(service.create('candidate-1', {
      name: '  React تهران  ',
      filters: { q: '  React  ', city: ' تهران ', employmentType: 'full_time' },
    })).resolves.toEqual(created);

    expect(harness.insert).toHaveBeenCalledOnce();
    expect(harness.insert).toHaveBeenCalledWith(savedSearches);
    expect(harness.insertValues).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'candidate-1',
      name: 'React تهران',
      filters: { q: 'React', city: 'تهران', employmentType: 'full_time' },
      emailEnabled: true,
      lastNotifiedJobId: null,
      lastNotifiedAt: expect.any(Date),
    }));
  });

  it('rejects empty filter sets and duplicate names', async () => {
    const service = new SavedSearchesService(createHarness().db);
    await expect(service.create('candidate-1', { name: 'جستجو', filters: {} }))
      .rejects.toBeInstanceOf(BadRequestException);

    const duplicate = new SavedSearchesService(createInsertHarness([]).db);
    await expect(duplicate.create('candidate-1', { name: 'React', filters: { q: 'React' } }))
      .rejects.toBeInstanceOf(ConflictException);

    const capped = new SavedSearchesService(createInsertHarness([], 20).db);
    await expect(capped.create('candidate-1', { name: 'More', filters: { q: 'React' } }))
      .rejects.toBeInstanceOf(BadRequestException);
  });

  it('resets the notification cursor and releases a lease when filters change', async () => {
    const existing = {
      id: 'search-1', name: 'React', filters: { q: 'React' }, emailEnabled: true,
      lastNotifiedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const updated = { id: 'search-1', name: 'React', filters: { city: 'رشت' }, emailEnabled: true };
    const harness = createHarness({ existing: [existing], updated: [updated] });
    const service = new SavedSearchesService(harness.db);

    await expect(service.update('candidate-1', 'search-1', { filters: { city: ' رشت ' } })).resolves.toEqual(updated);
    expect(harness.updateValues[0]).toMatchObject({
      filters: { city: 'رشت' },
      lastNotifiedAt: expect.any(Date),
      lastNotifiedJobId: null,
      notificationLeaseUntil: null,
    });
  });

  it('does not update or delete another candidate’s saved search', async () => {
    const harness = createHarness({ existing: [], deleted: [] });
    const service = new SavedSearchesService(harness.db);

    await expect(service.update('candidate-2', 'search-1', { name: 'Other' }))
      .rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove('candidate-2', 'search-1'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.update).not.toHaveBeenCalled();
  });
});
