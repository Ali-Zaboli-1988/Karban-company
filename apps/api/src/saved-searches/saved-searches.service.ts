import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { savedSearches, users, type SavedSearchFilters } from '../database/schema.js';
import type { CreateSavedSearchDto, SavedSearchFiltersDto, UpdateSavedSearchDto } from './dto/saved-search.dto.js';

const MAX_SAVED_SEARCHES_PER_USER = 20;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

@Injectable()
export class SavedSearchesService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async list(userId: string) {
    return this.db.select({
      id: savedSearches.id,
      name: savedSearches.name,
      filters: savedSearches.filters,
      emailEnabled: savedSearches.emailEnabled,
      createdAt: savedSearches.createdAt,
      updatedAt: savedSearches.updatedAt,
    }).from(savedSearches)
      .where(eq(savedSearches.userId, userId))
      .orderBy(desc(savedSearches.createdAt))
      .limit(MAX_SAVED_SEARCHES_PER_USER);
  }

  async create(userId: string, input: CreateSavedSearchDto) {
    const name = this.normalizeName(input.name);
    const filters = this.normalizeFilters(input.filters);
    return this.db.transaction(async (tx) => {
      const [owner] = await tx.select({ id: users.id }).from(users)
        .where(eq(users.id, userId)).for('update').limit(1);
      if (!owner) throw new NotFoundException('حساب کاربری پیدا نشد.');
      const [aggregate] = await tx.select({ total: count() }).from(savedSearches)
        .where(eq(savedSearches.userId, userId));
      if (Number(aggregate?.total ?? 0) >= MAX_SAVED_SEARCHES_PER_USER) {
        throw new BadRequestException(`حداکثر ${MAX_SAVED_SEARCHES_PER_USER} جستجوی ذخیره‌شده مجاز است.`);
      }
      const [created] = await tx.insert(savedSearches).values({
        userId,
        name,
        filters,
        emailEnabled: input.emailEnabled ?? true,
        lastNotifiedAt: new Date(),
        lastNotifiedJobId: null,
      }).onConflictDoNothing().returning({
        id: savedSearches.id,
        name: savedSearches.name,
        filters: savedSearches.filters,
        emailEnabled: savedSearches.emailEnabled,
        createdAt: savedSearches.createdAt,
        updatedAt: savedSearches.updatedAt,
      });
      if (!created) throw new ConflictException('نام این جستجو قبلاً استفاده شده است.');
      return created;
    });
  }

  async update(userId: string, id: string, input: UpdateSavedSearchDto) {
    if (input.name === undefined && input.filters === undefined && input.emailEnabled === undefined) {
      throw new BadRequestException('حداقل یک فیلد برای ویرایش لازم است.');
    }
    const [existing] = await this.db.select({
      id: savedSearches.id,
      name: savedSearches.name,
      filters: savedSearches.filters,
      emailEnabled: savedSearches.emailEnabled,
    }).from(savedSearches).where(and(
      eq(savedSearches.id, id),
      eq(savedSearches.userId, userId),
    )).limit(1);
    if (!existing) throw new NotFoundException('جستجوی ذخیره‌شده پیدا نشد.');

    const name = input.name === undefined ? existing.name : this.normalizeName(input.name);
    const filters = input.filters === undefined ? existing.filters : this.normalizeFilters(input.filters);
    const emailEnabled = input.emailEnabled ?? existing.emailEnabled;
    const resetNotificationCursor = input.filters !== undefined || (input.emailEnabled === true && !existing.emailEnabled);
    const invalidateLease = input.filters !== undefined || input.emailEnabled !== undefined;

    try {
      const [updated] = await this.db.update(savedSearches).set({
        name,
        filters,
        emailEnabled,
        ...(resetNotificationCursor ? { lastNotifiedAt: new Date(), lastNotifiedJobId: null } : {}),
        ...(invalidateLease ? { notificationLeaseUntil: null } : {}),
        updatedAt: new Date(),
      }).where(and(
        eq(savedSearches.id, id),
        eq(savedSearches.userId, userId),
      )).returning({
        id: savedSearches.id,
        name: savedSearches.name,
        filters: savedSearches.filters,
        emailEnabled: savedSearches.emailEnabled,
        createdAt: savedSearches.createdAt,
        updatedAt: savedSearches.updatedAt,
      });
      if (!updated) throw new NotFoundException('جستجوی ذخیره‌شده پیدا نشد.');
      return updated;
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('نام این جستجو قبلاً استفاده شده است.');
      throw error;
    }
  }

  async remove(userId: string, id: string) {
    const [deleted] = await this.db.delete(savedSearches).where(and(
      eq(savedSearches.id, id),
      eq(savedSearches.userId, userId),
    )).returning({ id: savedSearches.id });
    if (!deleted) throw new NotFoundException('جستجوی ذخیره‌شده پیدا نشد.');
    return { deleted: true };
  }

  private normalizeName(value: string): string {
    const name = value.normalize('NFKC').trim();
    const invalidControl = Array.from(name).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
    if (name.length < 2 || name.length > 100 || invalidControl) {
      throw new BadRequestException('نام جستجو معتبر نیست.');
    }
    return name;
  }

  private normalizeFilters(input: SavedSearchFiltersDto): SavedSearchFilters {
    const q = input.q?.normalize('NFKC').trim() || undefined;
    const city = input.city?.normalize('NFKC').trim() || undefined;
    const hasControl = (value: string | undefined) => value !== undefined && Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    });
    if ((q && q.length > 120) || (city && city.length > 80) || hasControl(q) || hasControl(city)) {
      throw new BadRequestException('مقدار فیلتر جستجو معتبر نیست.');
    }
    const filters: SavedSearchFilters = {
      q,
      city,
      employmentType: input.employmentType,
      workplaceMode: input.workplaceMode,
      categoryId: input.categoryId,
      skillId: input.skillId,
    };
    if (!Object.values(filters).some((value) => value !== undefined && value !== '')) {
      throw new BadRequestException('حداقل یک فیلتر برای ذخیره جستجو لازم است.');
    }
    return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== undefined && value !== '')) as SavedSearchFilters;
  }
}
