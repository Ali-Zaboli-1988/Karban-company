import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  applications, candidateProfiles, companies, companyMembers, interviewAppointments, jobs, notifications, userRoles, users,
} from '../database/schema.js';
import type { CreateAppointmentDto } from './dto/create-appointment.dto.js';
import type { RespondAppointmentDto } from './dto/respond-appointment.dto.js';
import { assertCompanyPermission } from '../companies/company-authorization.js';

const MIN_NOTICE_MS = 30 * 60 * 1000;
const MAX_SCHEDULE_HORIZON_MS = 90 * 24 * 60 * 60 * 1000;
const ACTIVE_APPOINTMENT_STATUSES = ['proposed', 'accepted'] as const;

@Injectable()
export class AppointmentsService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async listForCandidate(candidateId: string) {
    return this.db.select({
      id: interviewAppointments.id,
      applicationId: interviewAppointments.applicationId,
      scheduledAt: interviewAppointments.scheduledAt,
      durationMinutes: interviewAppointments.durationMinutes,
      mode: interviewAppointments.mode,
      location: interviewAppointments.location,
      meetingUrl: interviewAppointments.meetingUrl,
      note: interviewAppointments.note,
      status: interviewAppointments.status,
      respondedAt: interviewAppointments.respondedAt,
      jobTitle: jobs.title,
      companyName: companies.name,
    }).from(interviewAppointments)
      .innerJoin(applications, eq(interviewAppointments.applicationId, applications.id))
      .innerJoin(jobs, eq(applications.jobId, jobs.id))
      .innerJoin(companies, eq(interviewAppointments.companyId, companies.id))
      .where(eq(interviewAppointments.candidateId, candidateId))
      .orderBy(asc(interviewAppointments.scheduledAt))
      .limit(100);
  }

  async listForEmployer(employerId: string) {
    return this.db.select({
      id: interviewAppointments.id,
      applicationId: interviewAppointments.applicationId,
      candidateId: interviewAppointments.candidateId,
      scheduledAt: interviewAppointments.scheduledAt,
      durationMinutes: interviewAppointments.durationMinutes,
      mode: interviewAppointments.mode,
      location: interviewAppointments.location,
      meetingUrl: interviewAppointments.meetingUrl,
      note: interviewAppointments.note,
      status: interviewAppointments.status,
      respondedAt: interviewAppointments.respondedAt,
      jobTitle: jobs.title,
      candidateName: candidateProfiles.fullName,
      candidateCity: candidateProfiles.city,
    }).from(interviewAppointments)
      .innerJoin(applications, eq(interviewAppointments.applicationId, applications.id))
      .innerJoin(jobs, eq(applications.jobId, jobs.id))
      .innerJoin(candidateProfiles, eq(interviewAppointments.candidateId, candidateProfiles.userId))
      .innerJoin(companyMembers, and(
        eq(companyMembers.companyId, interviewAppointments.companyId),
        eq(companyMembers.userId, employerId),
      ))
      .where(inArray(companyMembers.memberRole, ['owner', 'recruiter']))
      .orderBy(asc(interviewAppointments.scheduledAt))
      .limit(100);
  }

  async createProposal(employerId: string, applicationId: string, input: CreateAppointmentDto) {
    const scheduledAt = new Date(input.scheduledAt);
    const now = Date.now();
    if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.getTime() < now + MIN_NOTICE_MS
      || scheduledAt.getTime() > now + MAX_SCHEDULE_HORIZON_MS) {
      throw new BadRequestException('زمان مصاحبه باید حداقل ۳۰ دقیقه و حداکثر ۹۰ روز از اکنون فاصله داشته باشد.');
    }
    if (!Number.isInteger(input.durationMinutes) || input.durationMinutes < 15 || input.durationMinutes > 180) {
      throw new BadRequestException('مدت مصاحبه باید بین ۱۵ تا ۱۸۰ دقیقه باشد.');
    }

    const location = input.location?.normalize('NFKC').trim() || null;
    const meetingUrl = input.meetingUrl?.trim() || null;
    const note = input.note?.normalize('NFKC').trim() || null;
    if (input.mode === 'in_person' && !location) throw new BadRequestException('برای مصاحبه حضوری، نشانی محل الزامی است.');
    if (input.mode !== 'in_person' && location) throw new BadRequestException('نشانی محل فقط برای مصاحبه حضوری مجاز است.');
    if (input.mode === 'video' && !this.isSafeMeetingUrl(meetingUrl)) {
      throw new BadRequestException('برای مصاحبه آنلاین، لینک معتبر HTTPS الزامی است.');
    }
    if (input.mode !== 'video' && meetingUrl) throw new BadRequestException('لینک جلسه فقط برای مصاحبه آنلاین مجاز است.');

    return this.db.transaction(async (tx) => {
      const [record] = await tx.select({
        id: applications.id,
        candidateId: applications.candidateId,
        status: applications.status,
        companyId: jobs.companyId,
        jobTitle: jobs.title,
      }).from(applications)
        .innerJoin(jobs, eq(applications.jobId, jobs.id))
        .where(eq(applications.id, applicationId))
        .for('update')
        .limit(1);
      if (!record) throw new NotFoundException('درخواست استخدام پیدا نشد.');
      if (record.status !== 'shortlisted' && record.status !== 'interview') {
        throw new ConflictException('برای این درخواست در وضعیت فعلی امکان برنامه‌ریزی مصاحبه وجود ندارد.');
      }

      const [membership] = await tx.select({
        companyId: companyMembers.companyId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers).where(and(
        eq(companyMembers.userId, employerId),
        eq(companyMembers.companyId, record.companyId),
      )).for('update').limit(1);
      if (!membership) throw new ForbiddenException('اجازه برنامه‌ریزی مصاحبه برای این آگهی را ندارید.');
      assertCompanyPermission(membership.memberRole, 'manage_hiring', 'اجازه برنامه‌ریزی مصاحبه برای این آگهی را ندارید.');

      const [candidate] = await tx.select({ id: users.id }).from(users)
        .innerJoin(userRoles, and(eq(userRoles.userId, users.id), eq(userRoles.role, 'candidate')))
        .where(and(eq(users.id, record.candidateId), eq(users.status, 'active')))
        .for('update')
        .limit(1);
      if (!candidate) throw new ConflictException('حساب کارجو در حال حاضر برای مصاحبه فعال نیست.');

      const [company] = await tx.select({ id: companies.id, verificationStatus: companies.verificationStatus })
        .from(companies).where(eq(companies.id, record.companyId)).for('update').limit(1);
      if (!company || company.verificationStatus !== 'verified') {
        throw new ConflictException('شرکت باید پیش از برنامه‌ریزی مصاحبه تأیید شده باشد.');
      }

      const [existing] = await tx.select({ id: interviewAppointments.id }).from(interviewAppointments)
        .where(and(
          eq(interviewAppointments.applicationId, applicationId),
          inArray(interviewAppointments.status, [...ACTIVE_APPOINTMENT_STATUSES]),
        )).limit(1);
      if (existing) throw new ConflictException('برای این درخواست یک مصاحبه فعال وجود دارد.');

      const endsAt = new Date(scheduledAt.getTime() + input.durationMinutes * 60_000);
      const [overlap] = await tx.select({ id: interviewAppointments.id }).from(interviewAppointments)
        .where(and(
          inArray(interviewAppointments.status, [...ACTIVE_APPOINTMENT_STATUSES]),
          or(
            eq(interviewAppointments.candidateId, record.candidateId),
            eq(interviewAppointments.companyId, record.companyId),
          ),
          lt(interviewAppointments.scheduledAt, endsAt),
          sql`${interviewAppointments.scheduledAt} + (${interviewAppointments.durationMinutes} * interval '1 minute') > ${scheduledAt}`,
        )).limit(1);
      if (overlap) throw new ConflictException('این زمان با مصاحبه فعال دیگری برای کارجو یا شرکت تداخل دارد.');

      const [created] = await tx.insert(interviewAppointments).values({
        applicationId,
        companyId: record.companyId,
        candidateId: record.candidateId,
        employerId,
        createdByUserId: employerId,
        scheduledAt,
        durationMinutes: input.durationMinutes,
        mode: input.mode,
        location,
        meetingUrl,
        note,
        status: 'proposed',
      }).returning({
        id: interviewAppointments.id,
        applicationId: interviewAppointments.applicationId,
        scheduledAt: interviewAppointments.scheduledAt,
        durationMinutes: interviewAppointments.durationMinutes,
        mode: interviewAppointments.mode,
        status: interviewAppointments.status,
      });
      await tx.insert(notifications).values({
        userId: record.candidateId,
        type: 'interview_proposed',
        title: 'زمان مصاحبه پیشنهاد شد',
        body: `برای درخواست «${record.jobTitle}» یک زمان مصاحبه پیشنهاد شده است.`,
        data: { appointmentId: created.id, applicationId },
      });
      return created;
    });
  }

  async respond(candidateId: string, appointmentId: string, input: RespondAppointmentDto) {
    const [initial] = await this.db.select({ applicationId: interviewAppointments.applicationId })
      .from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).limit(1);
    if (!initial) throw new NotFoundException('زمان مصاحبه پیدا نشد.');

    return this.db.transaction(async (tx) => {
      const [application] = await tx.select({ id: applications.id, status: applications.status })
        .from(applications).where(eq(applications.id, initial.applicationId)).for('update').limit(1);
      if (!application) throw new NotFoundException('درخواست استخدام پیدا نشد.');
      const [appointment] = await tx.select({
        id: interviewAppointments.id,
        candidateId: interviewAppointments.candidateId,
        employerId: interviewAppointments.employerId,
        status: interviewAppointments.status,
        scheduledAt: interviewAppointments.scheduledAt,
      }).from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).for('update').limit(1);
      if (!appointment) throw new NotFoundException('زمان مصاحبه پیدا نشد.');
      if (appointment.candidateId !== candidateId) throw new ForbiddenException();
      if (appointment.status !== 'proposed') throw new ConflictException('این پیشنهاد دیگر قابل پاسخ‌گویی نیست.');
      if (appointment.scheduledAt.getTime() <= Date.now()) throw new ConflictException('زمان پاسخ‌گویی به این پیشنهاد گذشته است.');
      if (application.status !== 'shortlisted' && application.status !== 'interview') {
        throw new ConflictException('وضعیت درخواست استخدام دیگر با این پیشنهاد مصاحبه سازگار نیست.');
      }

      const now = new Date();
      const [updated] = await tx.update(interviewAppointments).set({
        status: input.status,
        respondedAt: now,
        updatedAt: now,
      }).where(and(
        eq(interviewAppointments.id, appointmentId),
        eq(interviewAppointments.status, 'proposed'),
      )).returning({ id: interviewAppointments.id });
      if (!updated) throw new ConflictException('وضعیت پیشنهاد مصاحبه هم‌زمان تغییر کرده است.');

      if (input.status === 'accepted' && application.status === 'shortlisted') {
        await tx.update(applications).set({ status: 'interview', updatedAt: now }).where(and(
          eq(applications.id, application.id),
          eq(applications.status, 'shortlisted'),
        ));
      }
      await tx.insert(notifications).values({
        userId: appointment.employerId,
        type: input.status === 'accepted' ? 'interview_accepted' : 'interview_declined',
        title: input.status === 'accepted' ? 'کارجو مصاحبه را پذیرفت' : 'کارجو پیشنهاد مصاحبه را نپذیرفت',
        body: 'پاسخ کارجو به پیشنهاد زمان مصاحبه ثبت شد.',
        data: { appointmentId, applicationId: application.id, status: input.status },
      });
      return { id: appointmentId, status: input.status };
    });
  }

  async cancelByCandidate(candidateId: string, appointmentId: string) {
    const [initial] = await this.db.select({ applicationId: interviewAppointments.applicationId })
      .from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).limit(1);
    if (!initial) throw new NotFoundException('زمان مصاحبه پیدا نشد.');

    return this.db.transaction(async (tx) => {
      const [application] = await tx.select({ id: applications.id }).from(applications)
        .where(eq(applications.id, initial.applicationId)).for('update').limit(1);
      if (!application) throw new NotFoundException('درخواست استخدام پیدا نشد.');
      const [appointment] = await tx.select({
        id: interviewAppointments.id,
        candidateId: interviewAppointments.candidateId,
        employerId: interviewAppointments.employerId,
        status: interviewAppointments.status,
      }).from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).for('update').limit(1);
      if (!appointment) throw new NotFoundException('زمان مصاحبه پیدا نشد.');
      if (appointment.candidateId !== candidateId) throw new ForbiddenException();
      if (appointment.status !== 'accepted') {
        throw new ConflictException('فقط مصاحبه پذیرفته‌شده قابل لغو است؛ پیشنهاد در انتظار پاسخ را رد کنید.');
      }
      await tx.update(interviewAppointments).set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(interviewAppointments.id, appointmentId), eq(interviewAppointments.status, 'accepted')));
      await tx.insert(notifications).values({
        userId: appointment.employerId,
        type: 'interview_cancelled',
        title: 'کارجو مصاحبه را لغو کرد',
        body: 'کارجو پس از پذیرش، زمان مصاحبه را لغو کرده است.',
        data: { appointmentId },
      });
      return { id: appointmentId, status: 'cancelled' };
    });
  }

  async cancel(employerId: string, appointmentId: string) {
    const [initial] = await this.db.select({ applicationId: interviewAppointments.applicationId })
      .from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).limit(1);
    if (!initial) throw new NotFoundException('زمان مصاحبه پیدا نشد.');

    return this.db.transaction(async (tx) => {
      const [application] = await tx.select({ id: applications.id }).from(applications)
        .where(eq(applications.id, initial.applicationId)).for('update').limit(1);
      if (!application) throw new NotFoundException('درخواست استخدام پیدا نشد.');
      const [appointment] = await tx.select({
        id: interviewAppointments.id,
        companyId: interviewAppointments.companyId,
        candidateId: interviewAppointments.candidateId,
        employerId: interviewAppointments.employerId,
        status: interviewAppointments.status,
      }).from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).for('update').limit(1);
      if (!appointment) throw new NotFoundException('زمان مصاحبه پیدا نشد.');
      const [membership] = await tx.select({
        companyId: companyMembers.companyId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers)
        .where(and(eq(companyMembers.companyId, appointment.companyId), eq(companyMembers.userId, employerId)))
        .for('update').limit(1);
      if (!membership) throw new ForbiddenException();
      assertCompanyPermission(membership.memberRole, 'manage_hiring');
      if (appointment.status !== 'proposed' && appointment.status !== 'accepted') {
        throw new ConflictException('این مصاحبه دیگر قابل لغو نیست.');
      }
      await tx.update(interviewAppointments).set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(interviewAppointments.id, appointmentId), inArray(interviewAppointments.status, [...ACTIVE_APPOINTMENT_STATUSES])));
      await tx.insert(notifications).values({
        userId: appointment.candidateId,
        type: 'interview_cancelled',
        title: 'مصاحبه لغو شد',
        body: 'شرکت زمان مصاحبه را لغو کرده است.',
        data: { appointmentId },
      });
      if (appointment.employerId !== employerId) {
        await tx.insert(notifications).values({
          userId: appointment.employerId,
          type: 'interview_cancelled_by_colleague',
          title: 'مصاحبه توسط همکار لغو شد',
          body: 'یکی از اعضای شرکت زمان مصاحبه را لغو کرده است.',
          data: { appointmentId },
        });
      }
      return { id: appointmentId, status: 'cancelled' };
    });
  }

  async complete(employerId: string, appointmentId: string) {
    const [initial] = await this.db.select({ applicationId: interviewAppointments.applicationId })
      .from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).limit(1);
    if (!initial) throw new NotFoundException('زمان مصاحبه پیدا نشد.');

    return this.db.transaction(async (tx) => {
      const [application] = await tx.select({ id: applications.id }).from(applications)
        .where(eq(applications.id, initial.applicationId)).for('update').limit(1);
      if (!application) throw new NotFoundException('درخواست استخدام پیدا نشد.');
      const [appointment] = await tx.select({
        id: interviewAppointments.id,
        companyId: interviewAppointments.companyId,
        candidateId: interviewAppointments.candidateId,
        status: interviewAppointments.status,
        scheduledAt: interviewAppointments.scheduledAt,
        durationMinutes: interviewAppointments.durationMinutes,
      }).from(interviewAppointments).where(eq(interviewAppointments.id, appointmentId)).for('update').limit(1);
      if (!appointment) throw new NotFoundException('زمان مصاحبه پیدا نشد.');
      const [membership] = await tx.select({
        companyId: companyMembers.companyId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers)
        .where(and(eq(companyMembers.companyId, appointment.companyId), eq(companyMembers.userId, employerId)))
        .for('update').limit(1);
      if (!membership) throw new ForbiddenException();
      assertCompanyPermission(membership.memberRole, 'manage_hiring');
      if (appointment.status !== 'accepted' || appointment.scheduledAt.getTime() + appointment.durationMinutes * 60_000 > Date.now()) {
        throw new ConflictException('فقط مصاحبه پذیرفته‌شده پس از زمان برنامه‌ریزی قابل تکمیل است.');
      }
      await tx.update(interviewAppointments).set({ status: 'completed', updatedAt: new Date() })
        .where(and(eq(interviewAppointments.id, appointmentId), eq(interviewAppointments.status, 'accepted')));
      await tx.insert(notifications).values({
        userId: appointment.candidateId,
        type: 'interview_completed',
        title: 'مصاحبه تکمیل شد',
        body: 'شرکت وضعیت مصاحبه را تکمیل‌شده ثبت کرد.',
        data: { appointmentId },
      });
      return { id: appointmentId, status: 'completed' };
    });
  }

  private isSafeMeetingUrl(value: string | null): boolean {
    if (!value) return false;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
    } catch {
      return false;
    }
  }
}
