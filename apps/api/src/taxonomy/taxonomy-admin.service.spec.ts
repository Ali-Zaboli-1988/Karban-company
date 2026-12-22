import { BadRequestException, ConflictException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, categories, skills } from '../database/schema.js';
import { TaxonomyAdminService } from './taxonomy-admin.service.js';

type SelectRow = Record<string, unknown>;

function createHarness(input: {
  selectRows?: SelectRow[][];
  insertRows?: SelectRow[][];
  updateRows?: SelectRow[][];
  insertError?: unknown;
} = {}) {
  const selectRows = [...(input.selectRows ?? [])];
  const insertRows = [...(input.insertRows ?? [])];
  const updateRows = [...(input.updateRows ?? [])];
  const insertValues: Array<{ table: unknown; values: unknown }> = [];
  const updateValues: Array<{ table: unknown; values: unknown }> = [];
  const auditValues: unknown[] = [];

  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => {
        const builder = {
          for: vi.fn(() => builder),
          limit: vi.fn(async () => selectRows.shift() ?? []),
        };
        return builder;
      }),
    })),
  }));

  const insert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      insertValues.push({ table, values });
      if (table === auditLogs) auditValues.push(values);
      const promise = Promise.resolve([]);
      return Object.assign(promise, {
        returning: vi.fn(async () => {
          if (input.insertError) throw input.insertError;
          return insertRows.shift() ?? [];
        }),
      });
    }),
  }));

  const update = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updateValues.push({ table, values });
      return {
        where: vi.fn(() => ({
          returning: vi.fn(async () => updateRows.shift() ?? []),
        })),
      };
    }),
  }));

  const tx = { select, insert, update };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { transaction } as unknown as KarbanDatabase;
  return { db, transaction, select, insert, update, insertValues, updateValues, auditValues };
}

function service(db: KarbanDatabase): TaxonomyAdminService {
  return new TaxonomyAdminService(db);
}

describe('TaxonomyAdminService', () => {
  it('creates a normalized category and writes its audit event atomically', async () => {
    const created = {
      id: 'category-1', name: 'فناوری اطلاعات', slug: 'technology', parentId: null,
      sortOrder: 10, isActive: true,
    };
    const harness = createHarness({ insertRows: [[created]] });

    const result = await service(harness.db).createCategory(
      'admin-1', { name: '  فناوری اطلاعات  ', slug: 'technology', sortOrder: 10 }, '192.0.2.10',
    );

    expect(result).toEqual(created);
    expect(harness.insertValues[0]).toMatchObject({
      table: categories,
      values: { name: 'فناوری اطلاعات', slug: 'technology', sortOrder: 10, isActive: true },
    });
    expect(harness.auditValues[0]).toMatchObject({
      actorUserId: 'admin-1', action: 'taxonomy.category.created',
      entityType: 'category', entityId: 'category-1', ipAddress: '192.0.2.10',
    });
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it('rejects a category whose parent is inactive', async () => {
    const harness = createHarness({ selectRows: [[{ id: 'parent-1', isActive: false }]] });

    await expect(service(harness.db).createCategory('admin-1', {
      name: 'زیرشاخه', slug: 'child-category', parentId: 'parent-1',
    })).rejects.toBeInstanceOf(ConflictException);

    expect(harness.insert).not.toHaveBeenCalled();
    expect(harness.auditValues).toHaveLength(0);
  });

  it('does not deactivate a category while it has active child categories', async () => {
    const harness = createHarness({
      selectRows: [
        [{ id: 'category-1', name: 'فناوری', slug: 'technology', parentId: null, isActive: true }],
        [{ id: 'child-1' }],
      ],
    });

    await expect(service(harness.db).updateCategory('admin-1', 'category-1', { isActive: false }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.auditValues).toHaveLength(0);
  });

  it('soft-deactivates a category and audits the previous and next state', async () => {
    const current = {
      id: 'category-1', name: 'فناوری', slug: 'technology', parentId: null,
      sortOrder: 0, isActive: true,
    };
    const updated = { ...current, isActive: false };
    const harness = createHarness({ selectRows: [[current], []], updateRows: [[updated]] });

    const result = await service(harness.db).updateCategory('admin-1', 'category-1', { isActive: false });

    expect(result).toEqual(updated);
    expect(harness.updateValues[0]).toMatchObject({ table: categories, values: { isActive: false } });
    expect(harness.auditValues[0]).toMatchObject({
      action: 'taxonomy.category.updated',
      metadata: { previousActive: true, isActive: false },
    });
  });

  it('normalizes Persian skill names and requires an active category', async () => {
    const created = {
      id: 'skill-1', name: 'کتاب', normalizedName: 'کتاب', categoryId: 'category-1', isActive: true,
    };
    const harness = createHarness({
      selectRows: [[{ id: 'category-1', isActive: true }]],
      insertRows: [[created]],
    });

    const result = await service(harness.db).createSkill('admin-1', {
      name: ' كِتاب ', categoryId: 'category-1',
    });

    expect(result).toEqual(created);
    expect(harness.insertValues[0]).toMatchObject({
      table: skills,
      values: { name: 'كِتاب', normalizedName: 'کتاب', categoryId: 'category-1', isActive: true },
    });
    expect(harness.auditValues[0]).toMatchObject({ action: 'taxonomy.skill.created', entityType: 'skill' });
  });

  it('converts a duplicate normalized skill into a conflict response', async () => {
    const harness = createHarness({ insertError: { code: '23505' } });

    await expect(service(harness.db).createSkill('admin-1', { name: 'React' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.auditValues).toHaveLength(0);
  });

  it('does not reactivate a skill assigned to an inactive category', async () => {
    const current = {
      id: 'skill-1', name: 'React', normalizedName: 'react', categoryId: 'category-1', isActive: false,
    };
    const harness = createHarness({
      selectRows: [[current], [{ id: 'category-1', isActive: false }]],
    });

    await expect(service(harness.db).updateSkill('admin-1', 'skill-1', { isActive: true }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.auditValues).toHaveLength(0);
  });

  it('rejects empty category updates before opening a transaction', async () => {
    const harness = createHarness();

    await expect(service(harness.db).updateCategory('admin-1', 'category-1', {}))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(harness.transaction).not.toHaveBeenCalled();
  });
});
