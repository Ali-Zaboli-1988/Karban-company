import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, count, desc, eq, gt, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  applications, candidateProfiles, candidateSkills, categories, companies, companyMembers,
  conversations, conversationMembers, jobSkills, jobs, savedJobs, skills,
} from '../database/schema.js';
import type { CreateJobDto } from './dto/create-job.dto.js';
import type { ListJobsDto } from './dto/list-jobs.dto.js';

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

export function normalizePersian(value: string): string {
  return value.normalize('NFKC')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\u200c/g, ' ')
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .toLocaleLowerCase('fa')
    .replace(/\s+/g, ' ')
    .trim();
}

@Injectable()
export class JobsService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async create(userId: string, input: CreateJobDto) {
    if (input.salaryMinRial !== undefined && input.salaryMaxRial !== undefined &&
      input.salaryMaxRial < input.salaryMinRial) {
      throw new BadRequestException('حداکثر حقوق نمی‌تواند کمتر از حداقل حقوق باشد.');
    }
    const [membership] = await this.db.select({
      companyId: companyMembers.companyId,
      companyName: companies.name,
    }).from(companyMembers)
      .innerJoin(companies, eq(companyMembers.companyId, companies.id))
      .where(eq(companyMembers.userId, userId)).limit(1);
    if (!membership) throw new ForbiddenException('ابتدا پروفایل شرکت خود را ثبت کنید.');

    if (input.categoryId) {
      const [category] = await this.db.select({ id: categories.id }).from(categories)
        .where(and(eq(categories.id, input.categoryId), eq(categories.isActive, true))).limit(1);
      if (!category) throw new BadRequestException('دسته‌بندی انتخاب‌شده معتبر نیست.');
    }

    if (input.skillIds?.length) {
      const validSkills = await this.db.select({ id: skills.id }).from(skills)
        .where(and(inArray(skills.id, input.skillIds), eq(skills.isActive, true)));
      if (validSkills.length !== input.skillIds.length) throw new BadRequestException('یک یا چند مهارت معتبر نیستند.');
    }

    const slug = normalizePersian(input.title).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 150)
      + '-' + randomBytes(4).toString('hex');
    const normalizedSearch = normalizePersian([
      input.title, input.description, input.requirements, input.benefits ?? '',
      membership.companyName, input.city ?? '', input.province ?? '',
    ].join(' '));

    return this.db.transaction(async (tx) => {
      const [job] = await tx.insert(jobs).values({
        companyId: membership.companyId,
        createdByUserId: userId,
        categoryId: input.categoryId,
        title: input.title.trim(),
        slug,
        normalizedSearch,
        description: input.description.trim(),
        requirements: input.requirements.trim(),
        benefits: input.benefits?.trim(),
        employmentType: input.employmentType,
        workplaceMode: input.workplaceMode,
        city: input.city?.trim(),
        province: input.province?.trim(),
        salaryMinRial: input.salaryMinRial,
        salaryMaxRial: input.salaryMaxRial,
        salaryIsNegotiable: input.salaryIsNegotiable ?? false,
        experienceMinYears: input.experienceMinYears ?? 0,
        status: 'pending_review',
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      }).returning({ id: jobs.id, slug: jobs.slug, status: jobs.status });
      if (input.skillIds?.length) {
        await tx.insert(jobSkills).values(input.skillIds.map((skillId) => ({
          jobId: job.id,
          skillId,
          isRequired: true,
        })));
      }
      return job;
    });
  }

  async list(query: ListJobsDto) {
    const filters = [
      eq(jobs.status, 'published'),
      eq(companies.verificationStatus, 'verified'),
      or(isNull(jobs.expiresAt), gt(jobs.expiresAt, new Date())),
    ];
    if (query.q?.trim()) filters.push(ilike(jobs.normalizedSearch, '%' + escapeLike(normalizePersian(query.q)) + '%'));
    if (query.city?.trim()) filters.push(ilike(jobs.city, '%' + escapeLike(normalizePersian(query.city)) + '%'));
    if (query.employmentType) filters.push(eq(jobs.employmentType, query.employmentType));
    if (query.workplaceMode) filters.push(eq(jobs.workplaceMode, query.workplaceMode));
    if (query.categoryId) filters.push(eq(jobs.categoryId, query.categoryId));
    if (query.skillId) {
      filters.push(inArray(jobs.id, this.db.select({ jobId: jobSkills.jobId }).from(jobSkills)
        .where(eq(jobSkills.skillId, query.skillId))));
    }
    const where = and(...filters);
    const [total] = await this.db.select({ value: count() }).from(jobs)
      .innerJoin(companies, eq(jobs.companyId, companies.id)).where(where);
    const rows = await this.db.select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      city: jobs.city,
      province: jobs.province,
      employmentType: jobs.employmentType,
      workplaceMode: jobs.workplaceMode,
      salaryMinRial: jobs.salaryMinRial,
      salaryMaxRial: jobs.salaryMaxRial,
      salaryIsNegotiable: jobs.salaryIsNegotiable,
      publishedAt: jobs.publishedAt,
      companyName: companies.name,
      companySlug: companies.slug,
      companyVerified: companies.verificationStatus,
      isDemo: jobs.isDemo,
    }).from(jobs)
      .innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(where)
      .orderBy(desc(jobs.publishedAt), desc(jobs.createdAt))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit);
    return { data: rows, pagination: { page: query.page, limit: query.limit, total: total.value, pages: Math.ceil(total.value / query.limit) } };
  }

  async saved(userId: string) {
    return this.db.select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      city: jobs.city,
      employmentType: jobs.employmentType,
      workplaceMode: jobs.workplaceMode,
      companyName: companies.name,
      savedAt: savedJobs.createdAt,
    }).from(savedJobs)
      .innerJoin(jobs, eq(savedJobs.jobId, jobs.id))
      .innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(and(
        eq(savedJobs.candidateId, userId),
        eq(jobs.status, 'published'),
        eq(companies.verificationStatus, 'verified'),
        or(isNull(jobs.expiresAt), gt(jobs.expiresAt, new Date())),
      ))
      .orderBy(desc(savedJobs.createdAt));
  }

  async mine(userId: string) {
    const [membership] = await this.db.select({ companyId: companyMembers.companyId })
      .from(companyMembers).where(eq(companyMembers.userId, userId)).limit(1);
    if (!membership) return [];
    return this.db.select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      status: jobs.status,
      city: jobs.city,
      employmentType: jobs.employmentType,
      createdAt: jobs.createdAt,
    }).from(jobs).where(eq(jobs.companyId, membership.companyId))
      .orderBy(desc(jobs.createdAt));
  }

  async getBySlug(slug: string) {
    const [row] = await this.db.select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      description: jobs.description,
      requirements: jobs.requirements,
      benefits: jobs.benefits,
      employmentType: jobs.employmentType,
      workplaceMode: jobs.workplaceMode,
      city: jobs.city,
      province: jobs.province,
      salaryMinRial: jobs.salaryMinRial,
      salaryMaxRial: jobs.salaryMaxRial,
      salaryIsNegotiable: jobs.salaryIsNegotiable,
      experienceMinYears: jobs.experienceMinYears,
      publishedAt: jobs.publishedAt,
      expiresAt: jobs.expiresAt,
      viewCount: jobs.viewCount,
      companyId: companies.id,
      companyName: companies.name,
      companySlug: companies.slug,
      companyDescription: companies.description,
      companyIndustry: companies.industry,
      companyVerified: companies.verificationStatus,
      isDemo: jobs.isDemo,
    }).from(jobs)
      .innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(and(
        eq(jobs.slug, slug),
        eq(jobs.status, 'published'),
        eq(companies.verificationStatus, 'verified'),
        or(isNull(jobs.expiresAt), gt(jobs.expiresAt, new Date())),
      ))
      .limit(1);
    if (!row) throw new NotFoundException('آگهی پیدا نشد.');
    await this.db.update(jobs).set({ viewCount: sql`${jobs.viewCount} + 1` }).where(eq(jobs.id, row.id));
    const requiredSkills = await this.db.select({ id: skills.id, name: skills.name })
      .from(jobSkills).innerJoin(skills, eq(jobSkills.skillId, skills.id))
      .where(eq(jobSkills.jobId, row.id));
    return { ...row, requiredSkills };
  }

  async apply(userId: string, jobId: string, coverLetter?: string) {
    const [profile] = await this.db.select({ userId: candidateProfiles.userId })
      .from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).limit(1);
    if (!profile) throw new ForbiddenException('ابتدا پروفایل کارجوی خود را تکمیل کنید.');
    const [job] = await this.db.select({
      id: jobs.id,
      createdByUserId: jobs.createdByUserId,
      status: jobs.status,
      expiresAt: jobs.expiresAt,
    }).from(jobs)
      .innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(and(
        eq(jobs.id, jobId),
        eq(jobs.status, 'published'),
        eq(companies.verificationStatus, 'verified'),
        or(isNull(jobs.expiresAt), gt(jobs.expiresAt, new Date())),
      ))
      .limit(1);
    if (!job) {
      throw new NotFoundException('این آگهی در دسترس نیست.');
    }

    return this.db.transaction(async (tx) => {
      const [application] = await tx.insert(applications).values({
        jobId,
        candidateId: userId,
        coverLetter: coverLetter?.trim(),
        status: 'submitted',
      }).onConflictDoNothing().returning({ id: applications.id, status: applications.status });
      if (!application) throw new ConflictException('برای این آگهی قبلاً درخواست فرستاده‌اید.');
      const [conversation] = await tx.insert(conversations).values({
        applicationId: application.id,
      }).returning({ id: conversations.id });
      await tx.insert(conversationMembers).values([
        { conversationId: conversation.id, userId },
        { conversationId: conversation.id, userId: job.createdByUserId },
      ]);
      return { ...application, conversationId: conversation.id };
    });
  }

  async save(userId: string, jobId: string): Promise<{ saved: boolean }> {
    const [job] = await this.db.select({ id: jobs.id }).from(jobs)
      .innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(and(
        eq(jobs.id, jobId),
        eq(jobs.status, 'published'),
        eq(companies.verificationStatus, 'verified'),
        or(isNull(jobs.expiresAt), gt(jobs.expiresAt, new Date())),
      )).limit(1);
    if (!job) throw new NotFoundException('آگهی پیدا نشد.');
    await this.db.insert(savedJobs).values({ candidateId: userId, jobId }).onConflictDoNothing();
    return { saved: true };
  }

  async unsave(userId: string, jobId: string): Promise<{ saved: boolean }> {
    await this.db.delete(savedJobs).where(and(eq(savedJobs.candidateId, userId), eq(savedJobs.jobId, jobId)));
    return { saved: false };
  }

  async recommended(userId: string) {
    const ownSkills = await this.db.select({ skillId: candidateSkills.skillId })
      .from(candidateSkills).where(eq(candidateSkills.candidateId, userId));
    if (!ownSkills.length) return { data: [], message: 'برای دریافت پیشنهاد، مهارت‌های پروفایل خود را تکمیل کنید.' };
    const matches = await this.db.select({
      jobId: jobSkills.jobId,
      skillId: jobSkills.skillId,
    }).from(jobSkills).where(inArray(jobSkills.skillId, ownSkills.map((row) => row.skillId)));
    const scores = new Map<string, number>();
    for (const match of matches) scores.set(match.jobId, (scores.get(match.jobId) ?? 0) + 1);
    const ids = [...scores.keys()].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)).slice(0, 20);
    if (!ids.length) return { data: [] };
    const rows = await this.db.select({
      id: jobs.id,
      title: jobs.title,
      slug: jobs.slug,
      city: jobs.city,
      employmentType: jobs.employmentType,
      workplaceMode: jobs.workplaceMode,
      companyName: companies.name,
    }).from(jobs).innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(and(
        inArray(jobs.id, ids),
        eq(jobs.status, 'published'),
        eq(companies.verificationStatus, 'verified'),
        or(isNull(jobs.expiresAt), gt(jobs.expiresAt, new Date())),
      ));
    return { data: rows.map((row) => ({ ...row, matchingSkills: scores.get(row.id) ?? 0 }))
      .sort((a, b) => b.matchingSkills - a.matchingSkills) };
  }
}
