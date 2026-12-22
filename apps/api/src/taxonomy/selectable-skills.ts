import { and, eq, inArray } from 'drizzle-orm';
import type { KarbanDatabase } from '../database/database.module.js';
import { categories, skills } from '../database/schema.js';

type SelectExecutor = Pick<KarbanDatabase, 'select'>;

export async function findSelectableSkills(db: SelectExecutor, skillIds: string[]) {
  if (skillIds.length === 0) return [];

  const rows = await db.select({ id: skills.id, categoryId: skills.categoryId, isActive: skills.isActive })
    .from(skills)
    .where(inArray(skills.id, skillIds))
    .for('update');
  if (rows.length !== skillIds.length || rows.some((skill) => !skill.isActive)) return [];

  const categoryIds = [...new Set(rows.flatMap((skill) => skill.categoryId ? [skill.categoryId] : []))];
  if (categoryIds.length === 0) return rows.map((skill) => ({ id: skill.id }));

  const activeCategories = await db.select({ id: categories.id }).from(categories)
    .where(and(inArray(categories.id, categoryIds), eq(categories.isActive, true)))
    .for('update');
  const activeCategoryIds = new Set(activeCategories.map((category) => category.id));
  return rows
    .filter((skill) => !skill.categoryId || activeCategoryIds.has(skill.categoryId))
    .map((skill) => ({ id: skill.id }));
}
