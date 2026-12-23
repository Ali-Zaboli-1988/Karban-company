import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { auditLogs, candidateProfiles, companies, companyMembers, jobs, messages, notifications, privateFiles, refreshSessions, reportAppeals, reports, userRoles, users, candidateSkills, skills } from '../database/schema.js';
import { PrivateFilesService } from '../storage/private-files.service.js';
import { findSelectableSkills } from '../taxonomy/selectable-skills.js';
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

  async listCandidateProfiles(search = '', limit = 25, offset = 0) {
    const parsedLimit = Number.isFinite(limit) ? Math.trunc(limit) : 25;
    const parsedOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
    const safeLimit = Math.min(100, Math.max(1, parsedLimit || 25));
    const safeOffset = Math.min(1_000_000, Math.max(0, parsedOffset));
    const normalizedSearch = search.normalize('NFKC').trim().slice(0, 120);
    const filter = normalizedSearch
      ? or(
          ilike(candidateProfiles.fullName, `%${normalizedSearch}%`),
          ilike(users.email, `%${normalizedSearch}%`),
          ilike(candidateProfiles.city, `%${normalizedSearch}%`),
        )
      : undefined;
    const [items, totalRows] = await Promise.all([
      this.db.select({
        userId: candidateProfiles.userId,
        fullName: candidateProfiles.fullName,
        headline: candidateProfiles.headline,
        city: candidateProfiles.city,
        province: candidateProfiles.province,
        isPublic: candidateProfiles.isPublic,
        moderationHiddenAt: candidateProfiles.moderationHiddenAt,
        email: users.email,
        phone: users.phone,
        accountStatus: users.status,
        updatedAt: candidateProfiles.updatedAt,
      }).from(candidateProfiles)
        .innerJoin(users, eq(candidateProfiles.userId, users.id))
        .where(filter)
        .orderBy(desc(candidateProfiles.updatedAt), asc(candidateProfiles.userId))
        .limit(safeLimit)
        .offset(safeOffset),
      this.db.select({ total: count() }).from(candidateProfiles)
        .innerJoin(users, eq(candidateProfiles.userId, users.id))
        .where(filter),
    ]);
    return { items, total: totalRows[0]?.total ?? 0, limit: safeLimit, offset: safeOffset };
  }

  async getCandidateProfile(userId: string) {
    const [profile] = await this.db.select({
      userId: candidateProfiles.userId,
      fullName: candidateProfiles.fullName,
      headline: candidateProfiles.headline,
      bio: candidateProfiles.bio,
      city: candidateProfiles.city,
      province: candidateProfiles.province,
      experienceYears: candidateProfiles.experienceYears,
      expectedSalaryMinRial: candidateProfiles.expectedSalaryMinRial,
      expectedSalaryMaxRial: candidateProfiles.expectedSalaryMaxRial,
      shareResumeWithEmployers: candidateProfiles.shareResumeWithEmployers,
      isPublic: candidateProfiles.isPublic,
      moderationHiddenAt: candidateProfiles.moderationHiddenAt,
      moderationHiddenByUserId: candidateProfiles.moderationHiddenByUserId,
      email: users.email,
      phone: users.phone,
      accountStatus: users.status,
      createdAt: candidateProfiles.createdAt,
      updatedAt: candidateProfiles.updatedAt,
    }).from(candidateProfiles)
      .innerJoin(users, eq(candidateProfiles.userId, users.id))
      .where(eq(candidateProfiles.userId, userId)).limit(1);
    if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
    const profileSkills = await this.db.select({
      id: skills.id,
      name: skills.name,
      proficiency: candidateSkills.proficiency,
      yearsExperience: candidateSkills.yearsExperience,
    }).from(candidateSkills)
      .innerJoin(skills, eq(candidateSkills.skillId, skills.id))
      .where(eq(candidateSkills.candidateId, userId));
    return { ...profile, skills: profileSkills };
  }

  async updateCandidateProfile(adminId: string, userId: string, input: {
    fullName?: string;
    headline?: string;
    bio?: string;
    city?: string;
    province?: string;
    experienceYears?: number;
    expectedSalaryMinRial?: number | null;
    expectedSalaryMaxRial?: number | null;
    skillIds?: string[];
  }, ipAddress?: string) {
    const changedFields = Object.keys(input).filter((key) => input[key as keyof typeof input] !== undefined).sort();
    if (changedFields.length === 0) throw new BadRequestException('حداقل یک فیلد برای ویرایش ارسال کنید.');
    if (input.fullName !== undefined && input.fullName.normalize('NFKC').trim().length < 2) {
      throw new BadRequestException('نام و نام خانوادگی باید دست‌کم دو نویسه داشته باشد.');
    }
    for (const field of ['expectedSalaryMinRial', 'expectedSalaryMaxRial'] as const) {
      const value = input[field];
      if (value !== undefined && value !== null && !Number.isSafeInteger(value)) {
        throw new BadRequestException('مبلغ حقوق باید یک عدد صحیح امن باشد.');
      }
    }
    if (input.expectedSalaryMinRial != null && input.expectedSalaryMaxRial != null
      && input.expectedSalaryMaxRial < input.expectedSalaryMinRial) {
      throw new BadRequestException('حداکثر حقوق نمی‌تواند کمتر از حداقل حقوق باشد.');
    }

    await this.db.transaction(async (tx) => {
      const [current] = await tx.select({
        expectedSalaryMinRial: candidateProfiles.expectedSalaryMinRial,
        expectedSalaryMaxRial: candidateProfiles.expectedSalaryMaxRial,
      }).from(candidateProfiles)
        .where(eq(candidateProfiles.userId, userId)).for('update').limit(1);
      if (!current) throw new NotFoundException('پروفایل کارجو پیدا نشد.');

      const nextMin = input.expectedSalaryMinRial !== undefined ? input.expectedSalaryMinRial : current.expectedSalaryMinRial;
      const nextMax = input.expectedSalaryMaxRial !== undefined ? input.expectedSalaryMaxRial : current.expectedSalaryMaxRial;
      if (nextMin !== null && nextMax !== null && nextMax < nextMin) {
        throw new BadRequestException('حداکثر حقوق نمی‌تواند کمتر از حداقل حقوق باشد.');
      }

      const updates = {
        ...(input.fullName !== undefined ? { fullName: input.fullName.normalize('NFKC').trim() } : {}),
        ...(input.headline !== undefined ? { headline: input.headline.normalize('NFKC').trim() || null } : {}),
        ...(input.bio !== undefined ? { bio: input.bio.normalize('NFKC').trim() || null } : {}),
        ...(input.city !== undefined ? { city: input.city.normalize('NFKC').trim() || null } : {}),
        ...(input.province !== undefined ? { province: input.province.normalize('NFKC').trim() || null } : {}),
        ...(input.experienceYears !== undefined ? { experienceYears: input.experienceYears } : {}),
        ...(input.expectedSalaryMinRial !== undefined ? { expectedSalaryMinRial: input.expectedSalaryMinRial } : {}),
        ...(input.expectedSalaryMaxRial !== undefined ? { expectedSalaryMaxRial: input.expectedSalaryMaxRial } : {}),
        updatedAt: new Date(),
      };
      const [updated] = await tx.update(candidateProfiles).set(updates)
        .where(eq(candidateProfiles.userId, userId)).returning({ userId: candidateProfiles.userId });
      if (!updated) throw new NotFoundException('پروفایل کارجو پیدا نشد.');

      if (input.skillIds !== undefined) {
        const existingSkills = await tx.select({
          skillId: candidateSkills.skillId,
          proficiency: candidateSkills.proficiency,
          yearsExperience: candidateSkills.yearsExperience,
        }).from(candidateSkills).where(eq(candidateSkills.candidateId, userId));
        const existingById = new Map(existingSkills.map((skill) => [skill.skillId, skill]));
        const additions = input.skillIds.filter((skillId) => !existingById.has(skillId));
        const selectableSkills = await findSelectableSkills(tx, additions);
        if (selectableSkills.length !== additions.length) {
          throw new BadRequestException('یک یا چند مهارت جدید معتبر یا فعال نیستند.');
        }
        await tx.delete(candidateSkills).where(eq(candidateSkills.candidateId, userId));
        if (input.skillIds.length) {
          await tx.insert(candidateSkills).values(input.skillIds.map((skillId) => {
            const existing = existingById.get(skillId);
            return {
              candidateId: userId,
              skillId,
              proficiency: existing?.proficiency ?? 'intermediate',
              yearsExperience: existing?.yearsExperience ?? null,
            };
          }));
        }
      }

      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: 'candidate_profile.admin_updated',
        entityType: 'candidate_profile',
        entityId: userId,
        metadata: { changedFields },
        ipAddress,
      });
    });
    return this.getCandidateProfile(userId);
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

      const now = new Date();
      const publishedAt = input.action === 'approve' ? now : null;
      const expiresAt = publishedAt ? new Date(publishedAt.getTime() + 30 * 24 * 60 * 60 * 1000) : null;
      const [updated] = await tx.update(jobs).set({
        status: nextStatus,
        publishedAt,
        expiresAt,
        updatedAt: now,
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
        metadata: { reason: input.reason ?? null, previousStatus: job.status, nextStatus, expiresAt: expiresAt?.toISOString() ?? null },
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

  async candidateResumeAccess(adminId: string, reportId: string, reason: string, ipAddress?: string) {
    return this.privateFilesService.createAdminCandidateResumeDownload(adminId, reportId, reason, ipAddress);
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

  async listReports() {
    return this.db.select({
      id: reports.id,
      targetType: reports.targetType,
      targetId: reports.targetId,
      targetLabel: sql<string | null>`CASE
        WHEN ${reports.targetType} = 'job' THEN (SELECT title FROM jobs WHERE id = ${reports.targetId})
        WHEN ${reports.targetType} = 'company' THEN (SELECT name FROM companies WHERE id = ${reports.targetId})
        WHEN ${reports.targetType} IN ('profile', 'user') THEN (SELECT email FROM users WHERE id = ${reports.targetId})
        WHEN ${reports.targetType} = 'message' THEN (SELECT left(body, 160) FROM messages WHERE id = ${reports.targetId})
        ELSE NULL END`,
      reason: reports.reason,
      details: reports.details,
      status: reports.status,
      moderationAction: reports.moderationAction,
      resolutionNote: reports.resolutionNote,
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

  async updateReport(adminId: string, reportId: string, input: {
    status: 'reviewed' | 'dismissed' | 'actioned';
    action?: 'hide_content' | 'suspend_user';
    resolutionNote?: string;
  }) {
    const resolutionNote = input.resolutionNote?.normalize('NFKC').trim() || null;
    if (input.status === 'actioned' && (!input.action || (resolutionNote?.length ?? 0) < 10)) {
      throw new BadRequestException('برای اقدام اجرایی، نوع اقدام و دلیل ثبت‌شده الزامی است.');
    }
    if (input.status !== 'actioned' && input.action) {
      throw new BadRequestException('نوع اقدام فقط همراه وضعیت actioned مجاز است.');
    }

    return this.db.transaction(async (tx) => {
      const [report] = await tx.select({
        id: reports.id,
        targetType: reports.targetType,
        targetId: reports.targetId,
        status: reports.status,
      }).from(reports).where(eq(reports.id, reportId)).for('update').limit(1);
      if (!report || report.status !== 'open') throw new NotFoundException('گزارش باز برای بررسی پیدا نشد.');

      let previousState: Record<string, unknown> | null = null;
      if (input.status === 'actioned' && input.action === 'hide_content') {
        previousState = await this.hideReportedContent(tx, adminId, report.targetType, report.targetId);
      } else if (input.status === 'actioned' && input.action === 'suspend_user') {
        if (report.targetType !== 'user' && report.targetType !== 'profile') {
          throw new BadRequestException('تعلیق حساب فقط برای گزارش مستقیم حساب یا پروفایل مجاز است.');
        }
        const [target] = await tx.select({ id: users.id, status: users.status }).from(users)
          .where(eq(users.id, report.targetId)).for('update').limit(1);
        if (!target) throw new NotFoundException('حساب گزارش‌شده پیدا نشد.');
        if (target.status !== 'active') throw new ConflictException('حساب در وضعیت فعلی قابل تعلیق نیست.');
        const [privilegedMembership] = await tx.select({ role: userRoles.role }).from(userRoles).where(and(
          eq(userRoles.userId, report.targetId),
          inArray(userRoles.role, ['admin', 'support']),
        )).limit(1);
        if (privilegedMembership) throw new ConflictException('تعلیق حساب‌های مدیریتی از مسیر گزارش عمومی مجاز نیست.');
        const [profile] = await tx.select({ isPublic: candidateProfiles.isPublic }).from(candidateProfiles)
          .where(eq(candidateProfiles.userId, report.targetId)).limit(1);
        previousState = { userStatus: target.status, profileIsPublic: profile?.isPublic ?? null };
        const now = new Date();
        await tx.update(users).set({ status: 'suspended', updatedAt: now }).where(eq(users.id, report.targetId));
        if (profile) await tx.update(candidateProfiles).set({ isPublic: false, updatedAt: now })
          .where(eq(candidateProfiles.userId, report.targetId));
      }

      const now = new Date();
      const [updated] = await tx.update(reports).set({
        status: input.status,
        moderationAction: input.action ?? null,
        moderationPreviousState: previousState,
        resolutionNote,
        reviewedByUserId: adminId,
        reviewedAt: now,
      }).where(and(eq(reports.id, reportId), eq(reports.status, 'open')))
        .returning({ id: reports.id });
      if (!updated) throw new ConflictException('وضعیت گزارش هم‌زمان تغییر کرده است.');
      if (input.status === 'actioned') {
        let recipientIds: string[] = [];
        if (report.targetType === 'job') {
          const [job] = await tx.select({ userId: jobs.createdByUserId }).from(jobs).where(eq(jobs.id, report.targetId)).limit(1);
          if (job) recipientIds = [job.userId];
        } else if (report.targetType === 'company') {
          const members = await tx.select({ userId: companyMembers.userId }).from(companyMembers)
            .where(eq(companyMembers.companyId, report.targetId));
          recipientIds = members.map((member) => member.userId);
        } else if (report.targetType === 'message') {
          const [message] = await tx.select({ userId: messages.senderId }).from(messages).where(eq(messages.id, report.targetId)).limit(1);
          if (message) recipientIds = [message.userId];
        } else {
          recipientIds = [report.targetId];
        }
        const recipients = [...new Set(recipientIds)].filter((id) => id !== adminId);
        if (recipients.length) {
          await tx.insert(notifications).values(recipients.map((userId) => ({
            userId,
            type: 'moderation_action_taken',
            title: 'اقدام نظارتی درباره محتوا یا حساب شما',
            body: (resolutionNote ?? 'یک اقدام نظارتی درباره محتوای مرتبط با حساب شما ثبت شد.').slice(0, 500),
            data: { reportId, targetType: report.targetType, targetId: report.targetId, action: input.action },
          })));
        }
      }

      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: input.status === 'actioned' ? 'report.actioned' : 'report.' + input.status,
        entityType: 'report',
        entityId: reportId,
        metadata: { status: input.status, action: input.action ?? null, targetType: report.targetType, targetId: report.targetId, resolutionNote, previousState },
      });
      return { id: reportId, status: input.status, action: input.action ?? null };
    });
  }

  async listAppeals() {
    return this.db.select({
      id: reportAppeals.id,
      reportId: reportAppeals.reportId,
      appellantUserId: reportAppeals.appellantUserId,
      appellantEmail: users.email,
      reason: reportAppeals.reason,
      status: reportAppeals.status,
      createdAt: reportAppeals.createdAt,
      targetType: reports.targetType,
      targetId: reports.targetId,
      targetLabel: sql<string | null>`CASE
        WHEN ${reports.targetType} = 'job' THEN (SELECT title FROM jobs WHERE id = ${reports.targetId})
        WHEN ${reports.targetType} = 'company' THEN (SELECT name FROM companies WHERE id = ${reports.targetId})
        WHEN ${reports.targetType} IN ('profile', 'user') THEN (SELECT email FROM users WHERE id = ${reports.targetId})
        WHEN ${reports.targetType} = 'message' THEN (SELECT left(body, 160) FROM messages WHERE id = ${reports.targetId})
        ELSE NULL END`,
      moderationAction: reports.moderationAction,
    }).from(reportAppeals)
      .innerJoin(users, eq(reportAppeals.appellantUserId, users.id))
      .innerJoin(reports, eq(reportAppeals.reportId, reports.id))
      .where(eq(reportAppeals.status, 'open'))
      .orderBy(asc(reportAppeals.createdAt)).limit(100);
  }

  async reviewAppeal(adminId: string, appealId: string, input: { status: 'accepted' | 'rejected'; decisionNote: string }) {
    const decisionNote = input.decisionNote.normalize('NFKC').trim();
    if (decisionNote.length < 10) throw new BadRequestException('دلیل تصمیم باید حداقل ۱۰ نویسه پس از پاک‌سازی داشته باشد.');
    return this.db.transaction(async (tx) => {
      const [appealReference] = await tx.select({ reportId: reportAppeals.reportId })
        .from(reportAppeals).where(eq(reportAppeals.id, appealId)).limit(1);
      if (!appealReference) throw new NotFoundException('اعتراض پیدا نشد.');
      const [report] = await tx.select({
        id: reports.id,
        targetType: reports.targetType,
        targetId: reports.targetId,
        status: reports.status,
        moderationAction: reports.moderationAction,
        moderationPreviousState: reports.moderationPreviousState,
      }).from(reports).where(eq(reports.id, appealReference.reportId)).for('update').limit(1);
      if (!report || report.status !== 'actioned' || !report.moderationAction) {
        throw new ConflictException('تصمیم قابل اعتراض دیگر فعال نیست.');
      }
      const [appeal] = await tx.select({
        id: reportAppeals.id,
        reportId: reportAppeals.reportId,
        appellantUserId: reportAppeals.appellantUserId,
        status: reportAppeals.status,
      }).from(reportAppeals).where(eq(reportAppeals.id, appealId)).for('update').limit(1);
      if (!appeal || appeal.status !== 'open') throw new NotFoundException('اعتراض باز برای بررسی پیدا نشد.');

      if (input.status === 'accepted') {
        await this.restoreModeratedTarget(tx, adminId, report.targetType, report.targetId, report.moderationAction, report.moderationPreviousState);
        if (report.moderationAction === 'suspend_user') {
          // Do not let pre-suspension sessions regain full access after an appeal restores the account.
          // The user can sign in again after the appeal decision; all old refresh sessions are revoked atomically.
          await tx.update(refreshSessions).set({ revokedAt: new Date(), replacedBySessionId: null }).where(and(
            eq(refreshSessions.userId, report.targetId),
            isNull(refreshSessions.revokedAt),
          ));
        }
      }
      const now = new Date();
      await tx.update(reportAppeals).set({
        status: input.status,
        decisionNote,
        reviewedByUserId: adminId,
        reviewedAt: now,
        updatedAt: now,
      }).where(and(eq(reportAppeals.id, appealId), eq(reportAppeals.status, 'open')));
      await tx.update(reports).set({
        status: input.status === 'accepted' ? 'appeal_accepted' : 'appeal_rejected',
        resolutionNote: input.decisionNote.normalize('NFKC').trim(),
        reviewedByUserId: adminId,
        reviewedAt: now,
      }).where(eq(reports.id, report.id));
      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: 'report.appeal_' + input.status,
        entityType: 'report_appeal',
        entityId: appealId,
        metadata: { reportId: report.id, status: input.status, decisionNote },
      });
      await tx.insert(notifications).values({
        userId: appeal.appellantUserId,
        type: 'moderation_appeal_decided',
        title: input.status === 'accepted' ? 'اعتراض شما پذیرفته شد' : 'اعتراض شما رد شد',
        body: decisionNote.slice(0, 500),
        data: { appealId, reportId: report.id, status: input.status },
      });
      return { id: appealId, status: input.status };
    });
  }

  private async hideReportedContent(tx: Parameters<KarbanDatabase['transaction']>[0] extends (tx: infer T) => unknown ? T : never, adminId: string, targetType: string, targetId: string): Promise<Record<string, unknown>> {
    const now = new Date();
    if (targetType === 'job') {
      const [job] = await tx.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, targetId)).for('update').limit(1);
      if (!job) throw new NotFoundException('آگهی گزارش‌شده پیدا نشد.');
      if (job.status === 'rejected') throw new ConflictException('آگهی از قبل در وضعیت ردشده است.');
      await tx.update(jobs).set({ status: 'rejected', updatedAt: now }).where(eq(jobs.id, targetId));
      return { status: job.status };
    }
    if (targetType === 'company') {
      const [company] = await tx.select({ verificationStatus: companies.verificationStatus, verifiedAt: companies.verifiedAt })
        .from(companies).where(eq(companies.id, targetId)).for('update').limit(1);
      if (!company) throw new NotFoundException('شرکت گزارش‌شده پیدا نشد.');
      if (company.verificationStatus === 'rejected') throw new ConflictException('شرکت از قبل رد شده است.');
      await tx.update(companies).set({ verificationStatus: 'rejected', verifiedAt: null, updatedAt: now }).where(eq(companies.id, targetId));
      return { verificationStatus: company.verificationStatus, verifiedAt: company.verifiedAt?.toISOString() ?? null };
    }
    if (targetType === 'profile') {
      const [profile] = await tx.select({ isPublic: candidateProfiles.isPublic, moderationHiddenAt: candidateProfiles.moderationHiddenAt, moderationHiddenByUserId: candidateProfiles.moderationHiddenByUserId }).from(candidateProfiles)
        .where(eq(candidateProfiles.userId, targetId)).for('update').limit(1);
      if (!profile) throw new NotFoundException('پروفایل گزارش‌شده پیدا نشد.');
      if (!profile.isPublic) throw new ConflictException('پروفایل از قبل عمومی نیست.');
      await tx.update(candidateProfiles).set({ isPublic: false, moderationHiddenAt: now, moderationHiddenByUserId: adminId, updatedAt: now }).where(eq(candidateProfiles.userId, targetId));
      return { isPublic: profile.isPublic, moderationHiddenAt: profile.moderationHiddenAt?.toISOString() ?? null, moderationHiddenByUserId: profile.moderationHiddenByUserId };
    }
    if (targetType === 'message') {
      const [message] = await tx.select({ moderationHiddenAt: messages.moderationHiddenAt })
        .from(messages).where(eq(messages.id, targetId)).for('update').limit(1);
      if (!message) throw new NotFoundException('پیام گزارش‌شده پیدا نشد.');
      if (message.moderationHiddenAt) throw new ConflictException('پیام از قبل مخفی شده است.');
      await tx.update(messages).set({ moderationHiddenAt: now, moderationHiddenByUserId: adminId })
        .where(eq(messages.id, targetId));
      await tx.update(notifications).set({ body: 'این پیام توسط ناظر مخفی شده است.' }).where(and(
        eq(notifications.type, 'new_message'),
        sql`${notifications.data}->>'messageId' = ${targetId}`,
      ));
      return { moderationHiddenAt: null, moderationHiddenByUserId: null };
    }
    throw new BadRequestException('این نوع هدف با اقدام مخفی‌سازی پشتیبانی نمی‌شود.');
  }

  private async restoreModeratedTarget(
    tx: Parameters<KarbanDatabase['transaction']>[0] extends (tx: infer T) => unknown ? T : never,
    _adminId: string,
    targetType: string,
    targetId: string,
    action: string,
    previousState: Record<string, unknown> | null,
  ): Promise<void> {
    if (!previousState) throw new ConflictException('اطلاعات وضعیت قبلی برای بازگردانی موجود نیست.');
    const now = new Date();
    if (action === 'suspend_user') {
      if (targetType !== 'user' && targetType !== 'profile') throw new BadRequestException('نوع هدف تعلیق معتبر نیست.');
      const previousStatus = previousState.userStatus;
      if (typeof previousStatus !== 'string') throw new ConflictException('وضعیت قبلی حساب ثبت نشده است.');
      const [currentUser] = await tx.select({ status: users.status }).from(users)
        .where(eq(users.id, targetId)).for('update').limit(1);
      if (!currentUser) throw new NotFoundException('حساب موردنظر برای بازگردانی پیدا نشد.');
      if (currentUser.status !== 'suspended') throw new ConflictException('وضعیت حساب پس از اقدام نظارتی تغییر کرده است؛ بازگردانی خودکار امن نیست.');
      await tx.update(users).set({ status: previousStatus as typeof users.$inferSelect.status, updatedAt: now }).where(eq(users.id, targetId));
      if (typeof previousState.profileIsPublic === 'boolean') {
        await tx.update(candidateProfiles).set({ isPublic: previousState.profileIsPublic, updatedAt: now })
          .where(eq(candidateProfiles.userId, targetId));
      }
      return;
    }
    if (action !== 'hide_content') throw new ConflictException('نوع اقدام قبلی قابل بازگردانی نیست.');
    if (targetType === 'job') {
      if (typeof previousState.status !== 'string') throw new ConflictException('وضعیت قبلی آگهی ثبت نشده است.');
      const [job] = await tx.select({ expiresAt: jobs.expiresAt }).from(jobs).where(eq(jobs.id, targetId)).for('update').limit(1);
      if (!job) throw new NotFoundException('آگهی پیدا نشد.');
      let status = previousState.status as typeof jobs.$inferSelect.status;
      if (status === 'published' && job.expiresAt && job.expiresAt.getTime() <= now.getTime()) status = 'expired';
      await tx.update(jobs).set({ status, updatedAt: now }).where(eq(jobs.id, targetId));
      return;
    }
    if (targetType === 'company') {
      if (typeof previousState.verificationStatus !== 'string') throw new ConflictException('وضعیت قبلی شرکت ثبت نشده است.');
      const verifiedAt = typeof previousState.verifiedAt === 'string' ? new Date(previousState.verifiedAt) : null;
      await tx.update(companies).set({
        verificationStatus: previousState.verificationStatus as typeof companies.$inferSelect.verificationStatus,
        verifiedAt: verifiedAt && Number.isFinite(verifiedAt.getTime()) ? verifiedAt : null,
        updatedAt: now,
      }).where(eq(companies.id, targetId));
      return;
    }
    if (targetType === 'profile') {
      if (typeof previousState.isPublic !== 'boolean') throw new ConflictException('وضعیت قبلی پروفایل ثبت نشده است.');
      await tx.update(candidateProfiles).set({ isPublic: previousState.isPublic, moderationHiddenAt: null, moderationHiddenByUserId: null, updatedAt: now }).where(eq(candidateProfiles.userId, targetId));
      return;
    }
    if (targetType === 'message') {
      await tx.update(messages).set({ moderationHiddenAt: null, moderationHiddenByUserId: null }).where(eq(messages.id, targetId));
      return;
    }
    throw new BadRequestException('نوع هدف برای بازگردانی پشتیبانی نمی‌شود.');
  }

}
