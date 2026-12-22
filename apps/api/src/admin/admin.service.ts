import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { auditLogs, companies, jobs, privateFiles, reports, supportTickets, users } from '../database/schema.js';
import { PrivateFilesService } from '../storage/private-files.service.js';
import type { ReviewJobDto } from './dto/review-job.dto.js';
import type { ReviewCompanyDto } from './dto/review-company.dto.js';

@Injectable()
export class AdminService {
  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly privateFilesService: PrivateFilesService,
  ) {}

  async overview() {
    const usersCount = await this.db.execute<{ count: string }>(sql`SELECT count(*)::text AS count FROM users WHERE status <> 'deleted'`);
    const [jobsCount] = await this.db.select({ total: count() }).from(jobs);
    const [pendingJobs] = await this.db.select({ total: count() }).from(jobs).where(eq(jobs.status, 'pending_review'));
    const [pendingCompanies] = await this.db.select({ total: count() }).from(companies).where(inArray(companies.verificationStatus, ['pending', 'unverified']));
    return {
      users: Number(usersCount.rows[0]?.count ?? 0),
      jobs: jobsCount.total,
      pendingJobs: pendingJobs.total,
      pendingCompanies: pendingCompanies.total,
    };
  }

  async pendingJobs() {
    return this.db.select({
      id: jobs.id,
      title: jobs.title,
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
      expiresAt: jobs.expiresAt,
      createdAt: jobs.createdAt,
      companyId: companies.id,
      companyName: companies.name,
      companyDescription: companies.description,
      companyWebsite: companies.website,
      companyIndustry: companies.industry,
      companySizeRange: companies.sizeRange,
      companyCity: companies.city,
      companyProvince: companies.province,
      companyVerification: companies.verificationStatus,
    }).from(jobs).innerJoin(companies, eq(jobs.companyId, companies.id))
      .where(eq(jobs.status, 'pending_review'))
      .orderBy(asc(jobs.createdAt));
  }

  async reviewJob(adminId: string, jobId: string, input: ReviewJobDto, ipAddress?: string) {
    if (input.action === 'reject' && !input.reason?.trim()) {
      throw new BadRequestException('برای رد آگهی ثبت دلیل الزامی است.');
    }

    const nextStatus = input.action === 'approve' ? 'published' : 'rejected';
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select({
        id: jobs.id,
        companyId: jobs.companyId,
        status: jobs.status,
      }).from(jobs)
        .where(eq(jobs.id, jobId))
        .for('update')
        .limit(1);
      if (!job) throw new NotFoundException('آگهی پیدا نشد.');
      if (job.status !== 'pending_review') {
        throw new ConflictException('این آگهی در صف بازبینی نیست.');
      }

      const [company] = await tx.select({
        verificationStatus: companies.verificationStatus,
      }).from(companies)
        .where(eq(companies.id, job.companyId))
        .for('update')
        .limit(1);
      if (!company) throw new NotFoundException('شرکت آگهی پیدا نشد.');
      if (input.action === 'approve' && company.verificationStatus !== 'verified') {
        throw new ConflictException('پیش از انتشار آگهی، شرکت باید تأیید شود.');
      }

      const [updated] = await tx.update(jobs).set({
        status: nextStatus,
        publishedAt: input.action === 'approve' ? new Date() : null,
        updatedAt: new Date(),
      }).where(and(
        eq(jobs.id, jobId),
        eq(jobs.status, 'pending_review'),
      )).returning({ id: jobs.id });
      if (!updated) {
        throw new ConflictException('وضعیت آگهی در حین بازبینی تغییر کرده است.');
      }

      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: input.action === 'approve' ? 'job.approved' : 'job.rejected',
        entityType: 'job',
        entityId: jobId,
        metadata: { reason: input.reason ?? null, previousStatus: job.status, nextStatus },
        ipAddress,
      });

      return { id: jobId, status: nextStatus };
    });
  }

  async pendingCompanies() {
    return this.db.select({
      id: companies.id,
      name: companies.name,
      description: companies.description,
      website: companies.website,
      industry: companies.industry,
      sizeRange: companies.sizeRange,
      city: companies.city,
      province: companies.province,
      createdAt: companies.createdAt,
      verificationDocumentCount: sql<number>`(SELECT count(*)::int FROM private_files pf WHERE pf.company_id = ${companies.id} AND pf.purpose = 'company_verification' AND pf.status = 'quarantined' AND pf.scan_status = 'clean')`,
    }).from(companies).where(inArray(companies.verificationStatus, ['pending', 'unverified']))
      .orderBy(asc(companies.createdAt));
  }

  async listCompanyDocuments(companyId: string) {
    const [company] = await this.db.select({ id: companies.id }).from(companies)
      .where(eq(companies.id, companyId)).limit(1);
    if (!company) throw new NotFoundException('شرکت پیدا نشد.');
    return this.privateFilesService.listCompanyDocumentsForAdmin(companyId);
  }

  async companyDocumentDownload(adminId: string, fileId: string) {
    return this.privateFilesService.createAdminCompanyDocumentDownload(adminId, fileId);
  }

  async reviewCompany(adminId: string, companyId: string, input: ReviewCompanyDto, ipAddress?: string) {
    if (!input.note?.trim()) throw new BadRequestException('ثبت دلیل بررسی شرکت الزامی است.');
    const [company] = await this.db.select({
      id: companies.id,
      verificationStatus: companies.verificationStatus,
    }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!company) throw new NotFoundException('شرکت پیدا نشد.');
    if (!['pending', 'unverified'].includes(company.verificationStatus)) {
      throw new ConflictException('وضعیت این شرکت قابل بازبینی نیست.');
    }
    await this.db.transaction(async (tx) => {
      const [lockedCompany] = await tx.select({ verificationStatus: companies.verificationStatus })
        .from(companies).where(and(
          eq(companies.id, companyId),
          inArray(companies.verificationStatus, ['pending', 'unverified']),
        )).for('update').limit(1);
      if (!lockedCompany) throw new ConflictException('وضعیت شرکت در حین بازبینی توسط مدیر دیگری تغییر کرده است.');

      const reviewableDocuments = await tx.select({ id: privateFiles.id }).from(privateFiles).where(and(
        eq(privateFiles.companyId, companyId),
        eq(privateFiles.purpose, 'company_verification'),
        eq(privateFiles.status, 'quarantined'),
        eq(privateFiles.scanStatus, 'clean'),
      ));
      if (input.status === 'verified' && reviewableDocuments.length === 0) {
        throw new ConflictException('برای تأیید شرکت، دست‌کم یک مدرک بارگذاری‌شده و اسکن‌شده لازم است.');
      }

      const [updatedCompany] = await tx.update(companies).set({
        verificationStatus: input.status,
        verifiedAt: input.status === 'verified' ? new Date() : null,
        updatedAt: new Date(),
      }).where(and(
        eq(companies.id, companyId),
        eq(companies.verificationStatus, lockedCompany.verificationStatus),
      )).returning({ id: companies.id });
      if (!updatedCompany) throw new ConflictException('وضعیت شرکت در حین بازبینی توسط مدیر دیگری تغییر کرده است.');

      if (reviewableDocuments.length) {
        await tx.update(privateFiles).set({
          status: input.status === 'verified' ? 'approved' : 'rejected',
          reviewedByUserId: adminId,
          reviewedAt: new Date(),
          reviewNote: input.note,
          updatedAt: new Date(),
        }).where(and(
          eq(privateFiles.companyId, companyId),
          eq(privateFiles.purpose, 'company_verification'),
          eq(privateFiles.status, 'quarantined'),
          eq(privateFiles.scanStatus, 'clean'),
        ));
      }

      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: input.status === 'verified' ? 'company.verified' : 'company.rejected',
        entityType: 'company',
        entityId: companyId,
        metadata: {
          note: input.note ?? null,
          previousStatus: lockedCompany.verificationStatus,
          nextStatus: input.status,
          reviewedDocuments: reviewableDocuments.length,
        },
        ipAddress,
      });
    });
    return { id: companyId, verificationStatus: input.status };
  }

  async listSupportTickets() {
    return this.db.select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      body: supportTickets.body,
      status: supportTickets.status,
      priority: supportTickets.priority,
      createdAt: supportTickets.createdAt,
      userEmail: users.email,
    }).from(supportTickets).innerJoin(users, eq(supportTickets.userId, users.id))
      .where(inArray(supportTickets.status, ['open', 'in_progress']))
      .orderBy(asc(supportTickets.createdAt)).limit(100);
  }

  async updateSupportTicket(adminId: string, ticketId: string, status: string) {
    if (!['open', 'in_progress', 'resolved', 'closed'].includes(status)) {
      throw new ConflictException('وضعیت تیکت معتبر نیست.');
    }
    return this.db.transaction(async (tx) => {
      const [updated] = await tx.update(supportTickets).set({
        status,
        assignedToUserId: adminId,
        updatedAt: new Date(),
      }).where(eq(supportTickets.id, ticketId)).returning({ id: supportTickets.id });
      if (!updated) throw new NotFoundException('تیکت پیدا نشد.');
      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: 'support_ticket.status_changed',
        entityType: 'support_ticket',
        entityId: ticketId,
        metadata: { status },
      });
      return { id: ticketId, status };
    });
  }

  async listReports() {
    return this.db.select({
      id: reports.id,
      reason: reports.reason,
      details: reports.details,
      status: reports.status,
      createdAt: reports.createdAt,
      reporterEmail: users.email,
      jobTitle: jobs.title,
      companyName: companies.name,
    }).from(reports)
      .innerJoin(users, eq(reports.reporterId, users.id))
      .leftJoin(jobs, eq(reports.jobId, jobs.id))
      .leftJoin(companies, eq(reports.companyId, companies.id))
      .where(eq(reports.status, 'open'))
      .orderBy(asc(reports.createdAt)).limit(100);
  }

  async updateReport(adminId: string, reportId: string, status: 'reviewed' | 'dismissed') {
    return this.db.transaction(async (tx) => {
      const [updated] = await tx.update(reports).set({
        status,
        reviewedByUserId: adminId,
        reviewedAt: new Date(),
      }).where(and(eq(reports.id, reportId), eq(reports.status, 'open')))
        .returning({ id: reports.id });
      if (!updated) throw new NotFoundException('گزارش باز پیدا نشد.');
      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: 'report.' + status,
        entityType: 'report',
        entityId: reportId,
        metadata: { status },
      });
      return { id: reportId, status };
    });
  }
}
