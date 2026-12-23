import { BadRequestException, ConflictException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { CandidatesService } from './candidates.service.js';

function createHarness(
  skillRows: Array<{ id: string; categoryId: string | null; isActive: boolean }>,
  categoryRows: Array<{ id: string }> = [],
) {
  const queryResults = [[{ userId: 'candidate-1' }], skillRows, categoryRows];
  let selectCount = 0;
  const select = vi.fn(() => {
    const rows = queryResults[selectCount] ?? [];
    const index = selectCount++;
    return {
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          for: vi.fn(() => index === 0
            ? { limit: vi.fn(async () => rows) }
            : Promise.resolve(rows)),
        })),
      })),
    };
  });
  const deleteWhere = vi.fn(async () => undefined);
  const values = vi.fn(async () => undefined);
  const tx = {
    select,
    delete: vi.fn(() => ({ where: deleteWhere })),
    insert: vi.fn(() => ({ values })),
  };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { select, transaction } as unknown as KarbanDatabase;
  return { db, select, tx, transaction, deleteWhere, values };
}

describe('CandidatesService skill selection', () => {
  it('locks and validates skills/categories before replacing the candidate skill set', async () => {
    const harness = createHarness(
      [{ id: 'skill-1', categoryId: 'category-1', isActive: true }],
      [{ id: 'category-1' }],
    );
    const service = new CandidatesService(harness.db);
    vi.spyOn(service, 'getProfile').mockResolvedValue({ userId: 'candidate-1' } as never);

    await expect(service.setSkills('candidate-1', ['skill-1']))
      .resolves.toEqual({ userId: 'candidate-1' });

    expect(harness.select).toHaveBeenCalledTimes(3);
    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.tx.delete).toHaveBeenCalledOnce();
    expect(harness.tx.insert).toHaveBeenCalledOnce();
    expect(harness.values).toHaveBeenCalledWith([{
      candidateId: 'candidate-1', skillId: 'skill-1', proficiency: 'intermediate',
    }]);
  });

  it('rejects inactive-category skills before replacing existing selections', async () => {
    const harness = createHarness(
      [{ id: 'skill-1', categoryId: 'category-1', isActive: true }],
      [],
    );
    const service = new CandidatesService(harness.db);

    await expect(service.setSkills('candidate-1', ['skill-1']))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.tx.delete).not.toHaveBeenCalled();
  });

  it('allows clearing all skills without querying the taxonomy', async () => {
    const harness = createHarness([]);
    const service = new CandidatesService(harness.db);
    vi.spyOn(service, 'getProfile').mockResolvedValue({ userId: 'candidate-1' } as never);

    await expect(service.setSkills('candidate-1', [])).resolves.toEqual({ userId: 'candidate-1' });

    expect(harness.select).toHaveBeenCalledOnce();
    expect(harness.tx.delete).toHaveBeenCalledOnce();
    expect(harness.tx.insert).not.toHaveBeenCalled();
  });
});


describe('CandidatesService moderation visibility', () => {
  it('locks the profile row and does not allow republishing content hidden by moderation', async () => {
    const profile = { expectedSalaryMinRial: null, expectedSalaryMaxRial: null, moderationHiddenAt: new Date() };
    const limit = vi.fn(async () => [profile]);
    const forUpdate = vi.fn(() => ({ limit }));
    const where = vi.fn(() => ({ for: forUpdate }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const update = vi.fn();
    const tx = { select, update };
    const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
    const service = new CandidatesService({ transaction } as unknown as KarbanDatabase);

    await expect(service.updateProfile('candidate-1', { isPublic: true }))
      .rejects.toBeInstanceOf(ConflictException);
    expect(transaction).toHaveBeenCalledOnce();
    expect(forUpdate).toHaveBeenCalledWith('update');
    expect(update).not.toHaveBeenCalled();
  });

  it('updates an ordinary profile inside the same row-locked transaction', async () => {
    const profile = { expectedSalaryMinRial: null, expectedSalaryMaxRial: null, moderationHiddenAt: null };
    const limit = vi.fn(async () => [profile]);
    const forUpdate = vi.fn(() => ({ limit }));
    const where = vi.fn(() => ({ for: forUpdate }));
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const returning = vi.fn(async () => [{ userId: 'candidate-1' }]);
    const updateWhere = vi.fn(() => ({ returning }));
    const set = vi.fn(() => ({ where: updateWhere }));
    const update = vi.fn(() => ({ set }));
    const tx = { select, update };
    const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
    const service = new CandidatesService({ transaction } as unknown as KarbanDatabase);
    vi.spyOn(service, 'getProfile').mockResolvedValue({ userId: 'candidate-1', isPublic: true } as never);

    await expect(service.updateProfile('candidate-1', { isPublic: true }))
      .resolves.toMatchObject({ userId: 'candidate-1', isPublic: true });
    expect(forUpdate).toHaveBeenCalledWith('update');
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ isPublic: true, updatedAt: expect.any(Date) }));
  });
});
