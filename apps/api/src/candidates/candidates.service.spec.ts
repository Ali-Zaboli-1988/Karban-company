import { BadRequestException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { CandidatesService } from './candidates.service.js';

function createHarness(
  skillRows: Array<{ id: string; categoryId: string | null; isActive: boolean }>,
  categoryRows: Array<{ id: string }> = [],
) {
  const queryResults = [skillRows, categoryRows];
  const select = vi.fn(() => {
    const rows = queryResults.shift() ?? [];
    return {
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          for: vi.fn(async () => rows),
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

    expect(harness.select).toHaveBeenCalledTimes(2);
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

    expect(harness.select).not.toHaveBeenCalled();
    expect(harness.tx.delete).toHaveBeenCalledOnce();
    expect(harness.tx.insert).not.toHaveBeenCalled();
  });
});
