import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  candidateProfiles, companies, companyMembers, conversationMembers, jobs, messages, reportAppeals, reports, users,
} from '../database/schema.js';
import type { CreateReportDto } from './dto/create-report.dto.js';
import type { CreateAppealDto } from './dto/create-appeal.dto.js';
import { hasCompanyPermission } from '../companies/company-authorization.js';

@Injectable()
export class ReportsService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async create(userId: string, input: CreateReportDto) {
    const legacyTargetCount = Number(Boolean(input.jobId)) + Number(Boolean(input.companyId));
    let targetType = input.targetType;
    let targetId = input.targetId;
    if (legacyTargetCount) {
      if (legacyTargetCount !== 1 || targetType || targetId) {
        throw new BadRequestException('برای گزارش باید دقیقاً یک هدف مشخص شود.');
      }
      targetType = input.jobId ? 'job' : 'company';
      targetId = input.jobId ?? input.companyId;
    }
    if (!targetType || !targetId) throw new BadRequestException('هدف گزارش مشخص نشده است.');

    let jobId: string | null = null;
    let companyId: string | null = null;
    switch (targetType) {
      case 'job': {
        const [job] = await this.db.select({ id: jobs.id, companyId: jobs.companyId, createdByUserId: jobs.createdByUserId, status: jobs.status })
          .from(jobs).where(eq(jobs.id, targetId)).limit(1);
        if (!job || job.status !== 'published') throw new NotFoundException('آگهی عمومی گزارش‌شده پیدا نشد.');
        const [membership] = await this.db.select({ companyId: companyMembers.companyId }).from(companyMembers)
          .where(and(eq(companyMembers.companyId, job.companyId), eq(companyMembers.userId, userId))).limit(1);
        if (job.createdByUserId === userId || membership) throw new BadRequestException('امکان گزارش محتوای متعلق به خودتان وجود ندارد.');
        jobId = job.id;
        break;
      }
      case 'company': {
        const [company] = await this.db.select({ id: companies.id, verificationStatus: companies.verificationStatus }).from(companies)
          .where(eq(companies.id, targetId)).limit(1);
        if (!company || company.verificationStatus !== 'verified') throw new NotFoundException('شرکت عمومی گزارش‌شده پیدا نشد.');
        const [membership] = await this.db.select({ companyId: companyMembers.companyId }).from(companyMembers)
          .where(and(eq(companyMembers.companyId, targetId), eq(companyMembers.userId, userId))).limit(1);
        if (membership) throw new BadRequestException('امکان گزارش شرکت خودتان وجود ندارد.');
        companyId = company.id;
        break;
      }
      case 'profile': {
        if (targetId === userId) throw new BadRequestException('امکان گزارش پروفایل خودتان وجود ندارد.');
        const [profile] = await this.db.select({ userId: candidateProfiles.userId, isPublic: candidateProfiles.isPublic }).from(candidateProfiles)
          .where(eq(candidateProfiles.userId, targetId)).limit(1);
        if (!profile || !profile.isPublic) throw new NotFoundException('پروفایل عمومی گزارش‌شده پیدا نشد.');
        break;
      }
      case 'user': {
        if (targetId === userId) throw new BadRequestException('امکان گزارش حساب خودتان وجود ندارد.');
        const [target] = await this.db.select({ id: users.id, status: users.status }).from(users).where(eq(users.id, targetId)).limit(1);
        if (!target || target.status !== 'active') throw new NotFoundException('حساب گزارش‌شده پیدا نشد.');
        break;
      }
      case 'message': {
        const [message] = await this.db.select({ id: messages.id, senderId: messages.senderId, conversationId: messages.conversationId, moderationHiddenAt: messages.moderationHiddenAt })
          .from(messages).where(eq(messages.id, targetId)).limit(1);
        if (!message || message.moderationHiddenAt) throw new NotFoundException('پیام عمومی گزارش‌شده پیدا نشد.');
        if (message.senderId === userId) throw new BadRequestException('امکان گزارش پیام خودتان وجود ندارد.');
        const [membership] = await this.db.select({ conversationId: conversationMembers.conversationId })
          .from(conversationMembers).where(and(
            eq(conversationMembers.conversationId, message.conversationId),
            eq(conversationMembers.userId, userId),
          )).limit(1);
        if (!membership) throw new ForbiddenException('فقط اعضای گفت‌وگو می‌توانند پیام آن را گزارش کنند.');
        break;
      }
    }

    return this.db.transaction(async (tx) => {
      const lockKey = `${userId}:${targetType}:${targetId}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
      const [existing] = await tx.select({ id: reports.id }).from(reports).where(and(
        eq(reports.reporterId, userId),
        eq(reports.targetType, targetType),
        eq(reports.targetId, targetId),
        eq(reports.status, 'open'),
      )).limit(1);
      if (existing) throw new ConflictException('گزارش بازی برای این محتوا از حساب شما وجود دارد.');
      const [report] = await tx.insert(reports).values({
        reporterId: userId,
        targetType,
        targetId,
        jobId,
        companyId,
        reason: input.reason,
        details: input.details?.normalize('NFKC').trim() || null,
      }).returning({ id: reports.id, status: reports.status, createdAt: reports.createdAt });
      if (!report) throw new ConflictException('ثبت گزارش انجام نشد.');
      return report;
    });
  }
  async createAppeal(userId: string, reportId: string, input: CreateAppealDto) {
    const reason = input.reason.normalize('NFKC').trim();
    if (reason.length < 10) throw new BadRequestException('شرح اعتراض باید حداقل ۱۰ نویسه پس از پاک‌سازی داشته باشد.');
    return this.db.transaction(async (tx) => {
      const [report] = await tx.select({
        id: reports.id,
        targetType: reports.targetType,
        targetId: reports.targetId,
        status: reports.status,
        moderationAction: reports.moderationAction,
      }).from(reports).where(eq(reports.id, reportId)).for('update').limit(1);
      if (!report) throw new NotFoundException('گزارش موردنظر پیدا نشد.');
      if (report.status !== 'actioned' || !report.moderationAction) {
        throw new BadRequestException('فقط درباره تصمیم اجرایی‌شده امکان ثبت اعتراض وجود دارد.');
      }

      let authorized = false;
      if (report.targetType === 'user' || report.targetType === 'profile') {
        authorized = report.targetId === userId;
      } else if (report.targetType === 'message') {
        const [message] = await tx.select({ senderId: messages.senderId }).from(messages)
          .where(eq(messages.id, report.targetId)).limit(1);
        authorized = message?.senderId === userId;
      } else if (report.targetType === 'job') {
        const [job] = await tx.select({ companyId: jobs.companyId, createdByUserId: jobs.createdByUserId })
          .from(jobs).where(eq(jobs.id, report.targetId)).limit(1);
        if (job) {
          const [membership] = await tx.select({
            companyId: companyMembers.companyId,
            memberRole: companyMembers.memberRole,
          }).from(companyMembers)
            .where(and(eq(companyMembers.companyId, job.companyId), eq(companyMembers.userId, userId)))
            .for('update').limit(1);
          authorized = job.createdByUserId === userId || Boolean(membership && hasCompanyPermission(membership.memberRole, 'appeal_company'));
        }
      } else if (report.targetType === 'company') {
        const [membership] = await tx.select({ memberRole: companyMembers.memberRole }).from(companyMembers)
          .where(and(eq(companyMembers.companyId, report.targetId), eq(companyMembers.userId, userId)))
          .for('update').limit(1);
        authorized = Boolean(membership && hasCompanyPermission(membership.memberRole, 'appeal_company'));
      }
      if (!authorized) throw new ForbiddenException('فقط مالک محتوا یا عضو مجاز شرکت می‌تواند اعتراض ثبت کند.');

      const [appeal] = await tx.insert(reportAppeals).values({
        reportId,
        appellantUserId: userId,
        reason,
      }).onConflictDoNothing().returning({ id: reportAppeals.id, status: reportAppeals.status, createdAt: reportAppeals.createdAt });
      if (!appeal) throw new ConflictException('برای این گزارش یک اعتراض باز وجود دارد.');
      return appeal;
    });
  }

  async listAppealableReports(userId: string) {
    const ownedTarget = sql`(
      (${reports.targetType} IN ('user', 'profile') AND ${reports.targetId} = ${userId})
      OR (${reports.targetType} = 'message' AND EXISTS (
        SELECT 1 FROM messages m WHERE m.id = ${reports.targetId} AND m.sender_id = ${userId}
      ))
      OR (${reports.targetType} = 'job' AND EXISTS (
        SELECT 1 FROM jobs j WHERE j.id = ${reports.targetId} AND (
          j.created_by_user_id = ${userId} OR EXISTS (
            SELECT 1 FROM company_members cm WHERE cm.company_id = j.company_id AND cm.user_id = ${userId} AND cm.member_role = 'owner'
          )
        )
      ))
      OR (${reports.targetType} = 'company' AND EXISTS (
        SELECT 1 FROM company_members cm WHERE cm.company_id = ${reports.targetId} AND cm.user_id = ${userId} AND cm.member_role = 'owner'
      ))
    )`;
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
      moderationAction: reports.moderationAction,
      resolutionNote: reports.resolutionNote,
      status: reports.status,
      appealId: reportAppeals.id,
      appealStatus: reportAppeals.status,
      appealReason: reportAppeals.reason,
      appealDecisionNote: reportAppeals.decisionNote,
      createdAt: reports.createdAt,
    }).from(reports)
      .leftJoin(reportAppeals, and(
        eq(reportAppeals.reportId, reports.id),
        eq(reportAppeals.appellantUserId, userId),
      ))
      .where(and(
        inArray(reports.status, ['actioned', 'appeal_accepted', 'appeal_rejected']),
        ownedTarget,
      ))
      .orderBy(reports.createdAt)
      .limit(100);
  }

  async getMyAppeal(userId: string, reportId: string) {
    const [appeal] = await this.db.select({
      id: reportAppeals.id,
      reportId: reportAppeals.reportId,
      reason: reportAppeals.reason,
      status: reportAppeals.status,
      decisionNote: reportAppeals.decisionNote,
      createdAt: reportAppeals.createdAt,
      reviewedAt: reportAppeals.reviewedAt,
    }).from(reportAppeals).where(and(
      eq(reportAppeals.reportId, reportId),
      eq(reportAppeals.appellantUserId, userId),
    )).limit(1);
    if (!appeal) throw new NotFoundException('اعتراضی برای این گزارش از حساب شما ثبت نشده است.');
    return appeal;
  }

}
