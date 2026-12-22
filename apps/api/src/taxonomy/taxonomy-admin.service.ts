import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { auditLogs, categories, skills } from '../database/schema.js';
import { normalizePersian } from '../common/normalize-persian.js';
import type { CreateCategoryDto } from './dto/create-category.dto.js';
import type { UpdateCategoryDto } from './dto/update-category.dto.js';
import type { CreateSkillDto } from './dto/create-skill.dto.js';
import type { UpdateSkillDto } from './dto/update-skill.dto.js';

const CATEGORY_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

@Injectable()
export class TaxonomyAdminService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async listCategories() {
    return this.db.select({
      id: categories.id,
      name: categories.name,
      slug: categories.slug,
      parentId: categories.parentId,
      sortOrder: categories.sortOrder,
      isActive: categories.isActive,
    }).from(categories).orderBy(asc(categories.sortOrder), asc(categories.name));
  }

  async listSkills() {
    return this.db.select({
      id: skills.id,
      name: skills.name,
      normalizedName: skills.normalizedName,
      categoryId: skills.categoryId,
      categoryName: categories.name,
      categoryIsActive: categories.isActive,
      isActive: skills.isActive,
    }).from(skills)
      .leftJoin(categories, eq(skills.categoryId, categories.id))
      .orderBy(asc(categories.sortOrder), asc(skills.name))
      .limit(1000);
  }

  async createCategory(adminId: string, input: CreateCategoryDto, ipAddress?: string) {
    const name = this.normalizeName(input.name, 'نام دسته');
    const slug = this.normalizeSlug(input.slug);
    try {
      return await this.db.transaction(async (tx) => {
        if (input.parentId) await this.lockActiveCategory(tx, input.parentId);
        const [created] = await tx.insert(categories).values({
          name,
          slug,
          parentId: input.parentId ?? null,
          sortOrder: input.sortOrder ?? 0,
          isActive: true,
        }).returning({
          id: categories.id,
          name: categories.name,
          slug: categories.slug,
          parentId: categories.parentId,
          sortOrder: categories.sortOrder,
          isActive: categories.isActive,
        });
        if (!created) throw new ConflictException('ساخت دسته‌بندی انجام نشد.');
        await tx.insert(auditLogs).values({
          actorUserId: adminId,
          action: 'taxonomy.category.created',
          entityType: 'category',
          entityId: created.id,
          metadata: { name, slug, parentId: created.parentId, sortOrder: created.sortOrder },
          ipAddress: ipAddress ?? null,
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('این شناسه یا نام دسته‌بندی قبلاً ثبت شده است.');
      throw error;
    }
  }

  async updateCategory(adminId: string, categoryId: string, input: UpdateCategoryDto, ipAddress?: string) {
    const values: Partial<typeof categories.$inferInsert> = {};
    if (input.name !== undefined) values.name = this.normalizeName(input.name, 'نام دسته');
    if (input.slug !== undefined) values.slug = this.normalizeSlug(input.slug);
    if (input.sortOrder !== undefined) values.sortOrder = input.sortOrder;
    if (input.isActive !== undefined) values.isActive = input.isActive;
    if (Object.keys(values).length === 0) throw new BadRequestException('حداقل یک فیلد برای ویرایش لازم است.');

    try {
      return await this.db.transaction(async (tx) => {
        const [current] = await tx.select().from(categories)
          .where(eq(categories.id, categoryId)).for('update').limit(1);
        if (!current) throw new NotFoundException('دسته‌بندی پیدا نشد.');

        const nextActive = values.isActive ?? current.isActive;
        if (nextActive && current.parentId) await this.lockActiveCategory(tx, current.parentId);
        if (current.isActive && !nextActive) {
          const [activeChild] = await tx.select({ id: categories.id }).from(categories).where(and(
            eq(categories.parentId, categoryId),
            eq(categories.isActive, true),
          )).limit(1);
          if (activeChild) throw new ConflictException('ابتدا زیردسته‌های فعال را غیرفعال کنید.');
        }

        const [updated] = await tx.update(categories).set(values)
          .where(eq(categories.id, categoryId))
          .returning({
            id: categories.id,
            name: categories.name,
            slug: categories.slug,
            parentId: categories.parentId,
            sortOrder: categories.sortOrder,
            isActive: categories.isActive,
          });
        if (!updated) throw new ConflictException('دسته‌بندی هم‌زمان تغییر کرده است.');
        await tx.insert(auditLogs).values({
          actorUserId: adminId,
          action: 'taxonomy.category.updated',
          entityType: 'category',
          entityId: categoryId,
          metadata: {
            previousName: current.name,
            name: updated.name,
            previousSlug: current.slug,
            slug: updated.slug,
            previousSortOrder: current.sortOrder,
            sortOrder: updated.sortOrder,
            previousActive: current.isActive,
            isActive: updated.isActive,
          },
          ipAddress: ipAddress ?? null,
        });
        return updated;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('این شناسه یا نام دسته‌بندی قبلاً ثبت شده است.');
      throw error;
    }
  }

  async createSkill(adminId: string, input: CreateSkillDto, ipAddress?: string) {
    const name = this.normalizeName(input.name, 'نام مهارت');
    const normalizedName = normalizePersian(name);
    if (!normalizedName || normalizedName.length > 120) throw new BadRequestException('نام مهارت معتبر نیست.');
    try {
      return await this.db.transaction(async (tx) => {
        if (input.categoryId) await this.lockActiveCategory(tx, input.categoryId);
        const [created] = await tx.insert(skills).values({
          name,
          normalizedName,
          categoryId: input.categoryId ?? null,
          isActive: true,
        }).returning({
          id: skills.id,
          name: skills.name,
          normalizedName: skills.normalizedName,
          categoryId: skills.categoryId,
          isActive: skills.isActive,
        });
        if (!created) throw new ConflictException('ساخت مهارت انجام نشد.');
        await tx.insert(auditLogs).values({
          actorUserId: adminId,
          action: 'taxonomy.skill.created',
          entityType: 'skill',
          entityId: created.id,
          metadata: { name, normalizedName, categoryId: created.categoryId },
          ipAddress: ipAddress ?? null,
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('این مهارت یا شکل نرمال‌شده آن قبلاً ثبت شده است.');
      throw error;
    }
  }

  async updateSkill(adminId: string, skillId: string, input: UpdateSkillDto, ipAddress?: string) {
    const values: Partial<typeof skills.$inferInsert> = {};
    if (input.name !== undefined) {
      const name = this.normalizeName(input.name, 'نام مهارت');
      const normalizedName = normalizePersian(name);
      if (!normalizedName || normalizedName.length > 120) throw new BadRequestException('نام مهارت معتبر نیست.');
      values.name = name;
      values.normalizedName = normalizedName;
    }
    if (input.categoryId !== undefined) values.categoryId = input.categoryId;
    if (input.isActive !== undefined) values.isActive = input.isActive;
    if (Object.keys(values).length === 0) throw new BadRequestException('حداقل یک فیلد برای ویرایش لازم است.');

    try {
      return await this.db.transaction(async (tx) => {
        const [current] = await tx.select().from(skills)
          .where(eq(skills.id, skillId)).for('update').limit(1);
        if (!current) throw new NotFoundException('مهارت پیدا نشد.');
        const nextCategoryId = values.categoryId === undefined ? current.categoryId : values.categoryId;
        const nextActive = values.isActive ?? current.isActive;
        const categoryChanged = values.categoryId !== undefined && values.categoryId !== current.categoryId;
        const activating = !current.isActive && nextActive;
        if (nextActive && nextCategoryId && (categoryChanged || activating)) {
          await this.lockActiveCategory(tx, nextCategoryId);
        }

        const [updated] = await tx.update(skills).set(values)
          .where(eq(skills.id, skillId))
          .returning({
            id: skills.id,
            name: skills.name,
            normalizedName: skills.normalizedName,
            categoryId: skills.categoryId,
            isActive: skills.isActive,
          });
        if (!updated) throw new ConflictException('مهارت هم‌زمان تغییر کرده است.');
        await tx.insert(auditLogs).values({
          actorUserId: adminId,
          action: 'taxonomy.skill.updated',
          entityType: 'skill',
          entityId: skillId,
          metadata: {
            previousName: current.name,
            name: updated.name,
            previousNormalizedName: current.normalizedName,
            normalizedName: updated.normalizedName,
            previousCategoryId: current.categoryId,
            categoryId: updated.categoryId,
            previousActive: current.isActive,
            isActive: updated.isActive,
          },
          ipAddress: ipAddress ?? null,
        });
        return updated;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('این مهارت یا شکل نرمال‌شده آن قبلاً ثبت شده است.');
      throw error;
    }
  }

  private async lockActiveCategory(tx: Parameters<Parameters<KarbanDatabase['transaction']>[0]>[0], categoryId: string): Promise<void> {
    const [category] = await tx.select({ id: categories.id, isActive: categories.isActive })
      .from(categories).where(eq(categories.id, categoryId)).for('update').limit(1);
    if (!category) throw new NotFoundException('دسته‌بندی پیدا نشد.');
    if (!category.isActive) throw new ConflictException('دسته‌بندی غیرفعال است.');
  }

  private normalizeName(value: string, field: string): string {
    const name = value.normalize('NFKC').trim();
    const hasControlCharacter = Array.from(name).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
    if (!name || name.length > 100 || hasControlCharacter) {
      throw new BadRequestException(`${field} معتبر نیست.`);
    }
    return name;
  }

  private normalizeSlug(value: string): string {
    const slug = value.trim().toLowerCase();
    if (slug.length > 120 || !CATEGORY_SLUG.test(slug)) {
      throw new BadRequestException('شناسه دسته‌بندی باید فقط شامل حروف انگلیسی کوچک، عدد و خط تیره باشد.');
    }
    return slug;
  }
}
