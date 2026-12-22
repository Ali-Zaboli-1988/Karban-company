import type { KarbanDatabase } from '../database/database.module.js';
import { categories, skills } from '../database/schema.js';
import { findSelectableSkills } from './selectable-skills.js';

function createDb(input: {
  skills: Array<{ id: string; categoryId: string | null; isActive: boolean }>;
  categories?: Array<{ id: string }>;
}) {
  const selectRows = [input.skills, ...(input.skills.some((skill) => skill.categoryId) ? [input.categories ?? []] : [])];
  const fromCalls: unknown[] = [];
  const forCalls: string[] = [];
  const select = vi.fn(() => ({
    from: vi.fn((table: unknown) => {
      fromCalls.push(table);
      const rows = selectRows.shift() ?? [];
      return {
        where: vi.fn(() => ({
          for: vi.fn(async (mode: string) => {
            forCalls.push(mode);
            return rows;
          }),
        })),
      };
    }),
  }));
  return { db: { select } as unknown as KarbanDatabase, select, fromCalls, forCalls };
}

describe('findSelectableSkills', () => {
  it('locks skills and their categories before returning selectable IDs', async () => {
    const harness = createDb({
      skills: [{ id: 'skill-1', categoryId: 'category-1', isActive: true }],
      categories: [{ id: 'category-1' }],
    });

    await expect(findSelectableSkills(harness.db, ['skill-1'])).resolves.toEqual([{ id: 'skill-1' }]);

    expect(harness.select).toHaveBeenCalledTimes(2);
    expect(harness.fromCalls).toEqual([skills, categories]);
    expect(harness.forCalls).toEqual(['update', 'update']);
  });

  it('rejects skills whose category is inactive', async () => {
    const harness = createDb({
      skills: [{ id: 'skill-1', categoryId: 'category-1', isActive: true }],
      categories: [],
    });

    await expect(findSelectableSkills(harness.db, ['skill-1'])).resolves.toEqual([]);
  });

  it('rejects inactive skills before checking categories', async () => {
    const harness = createDb({
      skills: [{ id: 'skill-1', categoryId: 'category-1', isActive: false }],
      categories: [],
    });

    await expect(findSelectableSkills(harness.db, ['skill-1'])).resolves.toEqual([]);
    expect(harness.select).toHaveBeenCalledOnce();
  });

  it('allows active uncategorized skills', async () => {
    const harness = createDb({
      skills: [{ id: 'skill-1', categoryId: null, isActive: true }],
    });

    await expect(findSelectableSkills(harness.db, ['skill-1'])).resolves.toEqual([{ id: 'skill-1' }]);
    expect(harness.select).toHaveBeenCalledOnce();
  });

  it('avoids a database query for an empty skill selection', async () => {
    const harness = createDb({ skills: [] });

    await expect(findSelectableSkills(harness.db, [])).resolves.toEqual([]);
    expect(harness.select).not.toHaveBeenCalled();
  });
});
