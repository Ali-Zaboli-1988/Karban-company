import { Controller, Get, Query } from '@nestjs/common';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { Inject } from '@nestjs/common';
import { and, asc, eq, ilike, isNull, or } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { categories, skills } from '../database/schema.js';
import { normalizePersian } from '../common/normalize-persian.js';

class SkillsQueryDto {
  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsUUID('4')
  categoryId?: string;
}

@Controller()
export class TaxonomyController {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  @Get('categories')
  async listCategories() {
    return this.db.select({
      id: categories.id,
      name: categories.name,
      slug: categories.slug,
      parentId: categories.parentId,
    }).from(categories).where(eq(categories.isActive, true)).orderBy(asc(categories.sortOrder), asc(categories.name));
  }

  @Get('skills')
  async listSkills(@Query() query: SkillsQueryDto) {
    const filters = [eq(skills.isActive, true), or(isNull(skills.categoryId), eq(categories.isActive, true))];
    if (query.categoryId) filters.push(eq(skills.categoryId, query.categoryId));
    if (query.q?.trim()) {
      const normalizedQuery = normalizePersian(query.q).replace(/[\\%_]/g, '\\$&');
      if (normalizedQuery) filters.push(ilike(skills.normalizedName, '%' + normalizedQuery + '%'));
    }
    return this.db.select({
      id: skills.id,
      name: skills.name,
      categoryId: skills.categoryId,
    }).from(skills)
      .leftJoin(categories, eq(skills.categoryId, categories.id))
      .where(and(...filters))
      .orderBy(asc(skills.name))
      .limit(100);
  }
}
