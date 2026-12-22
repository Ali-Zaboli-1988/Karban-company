import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { companies, companyMembers } from '../database/schema.js';
import type { CreateCompanyDto } from './dto/create-company.dto.js';

@Injectable()
export class CompaniesService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async create(userId: string, input: CreateCompanyDto) {
    const [membership] = await this.db.select({ companyId: companyMembers.companyId })
      .from(companyMembers).where(eq(companyMembers.userId, userId)).limit(1);
    if (membership) throw new ConflictException('برای حساب شما قبلاً یک شرکت ثبت شده است.');

    const slug = 'company-' + randomBytes(5).toString('hex');
    return this.db.transaction(async (tx) => {
      const [company] = await tx.insert(companies).values({
        name: input.name.trim(),
        slug,
        description: input.description?.trim(),
        website: input.website,
        industry: input.industry,
        sizeRange: input.sizeRange,
        city: input.city,
        province: input.province,
        verificationStatus: 'pending',
      }).returning({
        id: companies.id,
        name: companies.name,
        slug: companies.slug,
        verificationStatus: companies.verificationStatus,
      });
      await tx.insert(companyMembers).values({ companyId: company.id, userId, memberRole: 'owner' });
      return company;
    });
  }

  async mine(userId: string) {
    const [result] = await this.db.select({
      id: companies.id,
      name: companies.name,
      slug: companies.slug,
      description: companies.description,
      website: companies.website,
      industry: companies.industry,
      sizeRange: companies.sizeRange,
      city: companies.city,
      province: companies.province,
      verificationStatus: companies.verificationStatus,
      isDemo: companies.isDemo,
    }).from(companyMembers)
      .innerJoin(companies, eq(companyMembers.companyId, companies.id))
      .where(eq(companyMembers.userId, userId)).limit(1);
    if (!result) throw new NotFoundException('هنوز شرکتی برای این حساب ثبت نشده است.');
    return result;
  }

  async update(userId: string, companyId: string, input: Partial<CreateCompanyDto>) {
    const [membership] = await this.db.select({ companyId: companyMembers.companyId })
      .from(companyMembers)
      .where(eq(companyMembers.companyId, companyId))
      .limit(1);
    if (!membership) throw new NotFoundException('شرکت پیدا نشد.');
    const [owned] = await this.db.select({ companyId: companyMembers.companyId })
      .from(companyMembers)
      .where(eq(companyMembers.userId, userId))
      .limit(1);
    if (owned?.companyId !== companyId) throw new ForbiddenException('اجازه ویرایش این شرکت را ندارید.');

    const [updated] = await this.db.update(companies).set({
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description.trim() } : {}),
      ...(input.website !== undefined ? { website: input.website } : {}),
      ...(input.industry !== undefined ? { industry: input.industry } : {}),
      ...(input.sizeRange !== undefined ? { sizeRange: input.sizeRange } : {}),
      ...(input.city !== undefined ? { city: input.city } : {}),
      ...(input.province !== undefined ? { province: input.province } : {}),
      updatedAt: new Date(),
    }).where(eq(companies.id, companyId)).returning({
      id: companies.id,
      name: companies.name,
      verificationStatus: companies.verificationStatus,
    });
    if (!updated) throw new NotFoundException();
    return updated;
  }
}
