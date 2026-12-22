import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  applications, candidateProfiles, companies, companyMembers, conversations, jobs, notifications,
} from '../database/schema.js';
import type { UpdateApplicationStatusDto } from './dto/update-application-status.dto.js';

const applicationTransitions: Record<string, string[]> = {
  submitted: ['viewed', 'shortlisted', 'rejected', 'withdrawn'],
  viewed: ['shortlisted', 'interview', 'rejected', 'withdrawn'],
  shortlisted: ['interview', 'offered', 'rejected', 'withdrawn'],
  interview: ['offered', 'rejected', 'withdrawn'],
  offered: ['hired', 'rejected', 'withdrawn'],
};

export function canTransitionApplicationStatus(from: string, to: string): boolean {
  return applicationTransitions[from]?.includes(to) ?? false;
}

@Injectable()
export class ApplicationsService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async mine(candidateId: string) {
    return this.db.select({
      id: applications.id,
      status: applications.status,
      createdAt: applications.createdAt,
      jobId: jobs.id,
      jobTitle: jobs.title,
      jobSlug: jobs.slug,
      companyName: companies.name,
      city: jobs.city,
    }).from(applications)
      .innerJoin(jobs, eq(applications.jobId, jobs.id))
      .innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(eq(applications.candidateId, candidateId))
      .orderBy(desc(applications.createdAt));
  }

  async forJob(employerId: string, jobId: string) {
    const [membership] = await this.db.select({ companyId: companyMembers.companyId })
      .from(companyMembers).where(eq(companyMembers.userId, employerId)).limit(1);
    if (!membership) throw new ForbiddenException();
    const [job] = await this.db.select({ id: jobs.id, companyId: jobs.companyId })
      .from(jobs).where(eq(jobs.id, jobId)).limit(1);
    if (!job || job.companyId !== membership.companyId) throw new ForbiddenException('به متقاضیان این آگهی دسترسی ندارید.');

    return this.db.select({
      id: applications.id,
      status: applications.status,
      coverLetter: applications.coverLetter,
      createdAt: applications.createdAt,
      candidateId: candidateProfiles.userId,
      candidateName: candidateProfiles.fullName,
      headline: candidateProfiles.headline,
      city: candidateProfiles.city,
      experienceYears: candidateProfiles.experienceYears,
      canDownloadResume: sql<boolean>`(${candidateProfiles.shareResumeWithEmployers} = true AND ${companies.verificationStatus} = 'verified' AND EXISTS (SELECT 1 FROM private_files pf WHERE pf.owner_user_id = ${candidateProfiles.userId} AND pf.object_key = ${candidateProfiles.resumeObjectKey} AND pf.purpose = 'candidate_resume' AND pf.status = 'approved' AND pf.scan_status = 'clean'))`,
      conversationId: conversations.id,
    }).from(applications)
      .innerJoin(jobs, eq(applications.jobId, jobs.id))
      .innerJoin(companies, eq(companies.id, jobs.companyId))
      .innerJoin(candidateProfiles, eq(applications.candidateId, candidateProfiles.userId))
      .leftJoin(conversations, eq(conversations.applicationId, applications.id))
      .where(eq(applications.jobId, jobId))
      .orderBy(desc(applications.createdAt));
  }

  async updateStatus(employerId: string, applicationId: string, input: UpdateApplicationStatusDto) {
    return this.db.transaction(async (tx) => {
      const [record] = await tx.select({
        id: applications.id,
        candidateId: applications.candidateId,
        currentStatus: applications.status,
        companyId: jobs.companyId,
      }).from(applications)
        .innerJoin(jobs, eq(applications.jobId, jobs.id))
        .where(eq(applications.id, applicationId))
        .for('update')
        .limit(1);
      if (!record) throw new NotFoundException('درخواست استخدام پیدا نشد.');

      const [membership] = await tx.select({ companyId: companyMembers.companyId })
        .from(companyMembers).where(eq(companyMembers.userId, employerId)).limit(1);
      if (!membership || membership.companyId !== record.companyId) {
        throw new ForbiddenException('اجازه تغییر وضعیت این درخواست را ندارید.');
      }

      if (!canTransitionApplicationStatus(record.currentStatus, input.status)) {
        throw new ConflictException('تغییر وضعیت درخواست با گردش‌کار مجاز سازگار نیست.');
      }

      const [updated] = await tx.update(applications).set({
        status: input.status,
        employerNote: input.employerNote?.trim(),
        updatedAt: new Date(),
      }).where(and(
        eq(applications.id, applicationId),
        eq(applications.status, record.currentStatus),
      )).returning({ id: applications.id });
      if (!updated) {
        throw new ConflictException('وضعیت درخواست در حین به‌روزرسانی تغییر کرده است.');
      }

      await tx.insert(notifications).values({
        userId: record.candidateId,
        type: 'application_status_changed',
        title: 'وضعیت درخواست استخدام تغییر کرد',
        body: 'وضعیت یکی از درخواست‌های استخدام شما به‌روزرسانی شد.',
        data: { applicationId, status: input.status },
      });
      return { id: applicationId, status: input.status };
    });
  }

  async withdraw(candidateId: string, applicationId: string) {
    return this.db.transaction(async (tx) => {
      const [record] = await tx.select({
        id: applications.id,
        candidateId: applications.candidateId,
        status: applications.status,
        employerId: jobs.createdByUserId,
      }).from(applications)
        .innerJoin(jobs, eq(applications.jobId, jobs.id))
        .where(eq(applications.id, applicationId))
        .for('update')
        .limit(1);
      if (!record) throw new NotFoundException('درخواست استخدام پیدا نشد.');
      if (record.candidateId !== candidateId) throw new ForbiddenException();
      if (!canTransitionApplicationStatus(record.status, 'withdrawn')) {
        throw new ConflictException('این درخواست در وضعیت فعلی قابل انصراف نیست.');
      }

      const [updated] = await tx.update(applications).set({
        status: 'withdrawn',
        updatedAt: new Date(),
      }).where(and(
        eq(applications.id, applicationId),
        eq(applications.status, record.status),
      )).returning({ id: applications.id });
      if (!updated) {
        throw new ConflictException('وضعیت درخواست در حین انصراف تغییر کرده است.');
      }

      await tx.insert(notifications).values({
        userId: record.employerId,
        type: 'application_withdrawn',
        title: 'کارجو از درخواست خود انصراف داد',
        body: 'یکی از متقاضیان از درخواست استخدام انصراف داده است.',
        data: { applicationId },
      });
      return { id: applicationId, status: 'withdrawn' };
    });
  }
}
