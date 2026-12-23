import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { AuthService, type AuthTransaction } from '../auth/auth.service.js';
import type { AccountDeletionProofDto } from '../auth/dto/account-deletion-proof.dto.js';
import { EmailService } from '../email/email.service.js';
import {
  auditLogs,
  companies,
  companyInvitations,
  companyMembers,
  companyOwnershipTransfers,
  notifications,
  users,
  userRoles,
} from '../database/schema.js';

type FormerOwnerRole = 'recruiter' | 'viewer';
const TRANSFER_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_COMPANY_MEMBERS = 1_000;

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; cause?: unknown };
  if (candidate.code === '23505') return true;
  return candidate.cause !== undefined && candidate.cause !== error
    ? isUniqueViolation(candidate.cause)
    : false;
}

@Injectable()
export class CompanyOwnershipTransfersService {
  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly auth: AuthService,
    private readonly email: EmailService,
  ) {}

  async list(ownerUserId: string) {
    const [membership] = await this.db.select({
      companyId: companyMembers.companyId,
      memberRole: companyMembers.memberRole,
    }).from(companyMembers)
      .where(eq(companyMembers.userId, ownerUserId))
      .limit(1);
    if (!membership) throw new NotFoundException('شرکت پیدا نشد.');
    if (membership.memberRole !== 'owner') {
      throw new ForbiddenException('فقط مالک شرکت می‌تواند وضعیت انتقال مالکیت را مشاهده کند.');
    }

    const now = new Date();
    const rows = await this.db.select({
      id: companyOwnershipTransfers.id,
      targetEmail: companyOwnershipTransfers.targetEmail,
      formerOwnerRole: companyOwnershipTransfers.formerOwnerRole,
      status: companyOwnershipTransfers.status,
      expiresAt: companyOwnershipTransfers.expiresAt,
      createdAt: companyOwnershipTransfers.createdAt,
      acceptedAt: companyOwnershipTransfers.acceptedAt,
      revokedAt: companyOwnershipTransfers.revokedAt,
    }).from(companyOwnershipTransfers)
      .where(eq(companyOwnershipTransfers.companyId, membership.companyId))
      .orderBy(desc(companyOwnershipTransfers.createdAt))
      .limit(20);

    return rows.map((row) => ({
      ...row,
      status: row.status === 'pending' && row.expiresAt <= now ? 'expired' : row.status,
    }));
  }

  async create(
    ownerUserId: string,
    targetUserId: string,
    formerOwnerRole: FormerOwnerRole,
    proof: AccountDeletionProofDto,
  ) {
    if (ownerUserId === targetUserId) {
      throw new ConflictException('مالک فعلی نمی‌تواند مالکیت را به خودش منتقل کند.');
    }

    const [ownerPreview] = await this.db.select({
      companyId: companyMembers.companyId,
      memberRole: companyMembers.memberRole,
    }).from(companyMembers).where(eq(companyMembers.userId, ownerUserId)).limit(1);
    if (!ownerPreview) throw new NotFoundException('شرکت پیدا نشد.');
    if (ownerPreview.memberRole !== 'owner') {
      throw new ForbiddenException('فقط مالک فعلی می‌تواند انتقال مالکیت را آغاز کند.');
    }
    const [targetPreview] = await this.db.select({ memberRole: companyMembers.memberRole })
      .from(companyMembers).where(and(
        eq(companyMembers.companyId, ownerPreview.companyId),
        eq(companyMembers.userId, targetUserId),
      )).limit(1);
    if (!targetPreview) throw new NotFoundException('عضو مقصد در این شرکت حضور ندارد.');
    if (targetPreview.memberRole !== 'recruiter' && targetPreview.memberRole !== 'viewer') {
      throw new ConflictException('فقط عضو استخدام‌کننده یا مشاهده‌گر می‌تواند مالک جدید شود.');
    }

    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + TRANSFER_TTL_MS);

    let transfer: {
      id: string;
      companyId: string;
      targetEmail: string;
      formerOwnerRole: FormerOwnerRole;
      expiresAt: Date;
      companyName: string;
    };

    try {
      transfer = await this.db.transaction(async (tx) => {
        await this.auth.verifySensitiveActionProof(tx as AuthTransaction, ownerUserId, proof, now);
        const ownerRoles = await tx.select({ role: userRoles.role })
          .from(userRoles).where(eq(userRoles.userId, ownerUserId)).limit(10);
        if (!ownerRoles.some((item) => item.role === 'employer')) {
          throw new ForbiddenException('مالک فعلی باید نقش کارفرما را داشته باشد.');
        }

        const [target] = await tx.select({
          id: users.id,
          email: users.email,
          status: users.status,
          emailVerifiedAt: users.emailVerifiedAt,
        }).from(users)
          .where(eq(users.id, targetUserId))
          .for('no key update')
          .limit(1);
        if (!target) throw new NotFoundException('حساب عضو مقصد پیدا نشد.');

        const targetRoles = await tx.select({ role: userRoles.role })
          .from(userRoles).where(eq(userRoles.userId, targetUserId)).limit(10);
        if (target.status !== 'active' || !target.emailVerifiedAt
          || !targetRoles.some((item) => item.role === 'employer')) {
          throw new ForbiddenException('مالک جدید باید حساب کارفرمایی فعال و ایمیل تأییدشده داشته باشد.');
        }

        const [ownerMembership] = await tx.select({
          companyId: companyMembers.companyId,
          memberRole: companyMembers.memberRole,
        }).from(companyMembers)
          .where(eq(companyMembers.userId, ownerUserId))
          .limit(1);
        if (!ownerMembership) throw new NotFoundException('شرکت پیدا نشد.');
        if (ownerMembership.memberRole !== 'owner') {
          throw new ForbiddenException('فقط مالک فعلی می‌تواند انتقال مالکیت را آغاز کند.');
        }

        const [pendingTransfer] = await tx.select({
          id: companyOwnershipTransfers.id,
          expiresAt: companyOwnershipTransfers.expiresAt,
        }).from(companyOwnershipTransfers)
          .where(and(
            eq(companyOwnershipTransfers.companyId, ownerMembership.companyId),
            eq(companyOwnershipTransfers.status, 'pending'),
          ))
          .for('update')
          .limit(1);
        if (pendingTransfer) {
          if (pendingTransfer.expiresAt > now) {
            throw new ConflictException('برای این شرکت یک درخواست انتقال مالکیت در انتظار پذیرش وجود دارد.');
          }
          await tx.update(companyOwnershipTransfers).set({ status: 'expired' })
            .where(eq(companyOwnershipTransfers.id, pendingTransfer.id));
          await tx.insert(auditLogs).values({
            actorUserId: ownerUserId,
            action: 'company.ownership_transfer.expired',
            entityType: 'company_ownership_transfer',
            entityId: pendingTransfer.id,
            metadata: { companyId: ownerMembership.companyId, reason: 'replaced_after_expiry' },
          });
        }

        const memberships = await tx.select({
          userId: companyMembers.userId,
          memberRole: companyMembers.memberRole,
        }).from(companyMembers)
          .where(eq(companyMembers.companyId, ownerMembership.companyId))
          .orderBy(asc(companyMembers.userId))
          .for('update')
          .limit(MAX_COMPANY_MEMBERS + 1);
        if (memberships.length > MAX_COMPANY_MEMBERS) {
          throw new ConflictException('تعداد اعضای شرکت از حد مجاز عملیات مدیریت بیشتر است؛ بررسی دستی لازم است.');
        }

        const ownerCount = memberships.filter((item) => item.memberRole === 'owner').length;
        if (ownerCount !== 1) {
          throw new ConflictException('انتقال مالکیت تا تعیین تکلیف داده‌های مالکیت تاریخی مسدود است.');
        }
        if (!memberships.some((item) => item.userId === ownerUserId && item.memberRole === 'owner')) {
          throw new ForbiddenException('مالکیت شرکت هم‌زمان تغییر کرده است.');
        }

        const targetMembership = memberships.find((item) => item.userId === targetUserId);
        if (!targetMembership) throw new NotFoundException('عضو مقصد در این شرکت حضور ندارد.');
        if (targetMembership.memberRole !== 'recruiter' && targetMembership.memberRole !== 'viewer') {
          throw new ConflictException('فقط عضو استخدام‌کننده یا مشاهده‌گر می‌تواند مالک جدید شود.');
        }

        const [company] = await tx.select({ name: companies.name })
          .from(companies).where(eq(companies.id, ownerMembership.companyId)).limit(1);
        if (!company) throw new NotFoundException('شرکت پیدا نشد.');

        const [created] = await tx.insert(companyOwnershipTransfers).values({
          companyId: ownerMembership.companyId,
          fromOwnerUserId: ownerUserId,
          toUserId: targetUserId,
          targetEmail: target.email.trim().toLowerCase(),
          formerOwnerRole,
          tokenHash,
          status: 'pending',
          expiresAt,
        }).returning({
          id: companyOwnershipTransfers.id,
          companyId: companyOwnershipTransfers.companyId,
          targetEmail: companyOwnershipTransfers.targetEmail,
          formerOwnerRole: companyOwnershipTransfers.formerOwnerRole,
          expiresAt: companyOwnershipTransfers.expiresAt,
        });

        await tx.insert(auditLogs).values({
          actorUserId: ownerUserId,
          action: 'company.ownership_transfer.created',
          entityType: 'company_ownership_transfer',
          entityId: created.id,
          metadata: {
            companyId: ownerMembership.companyId,
            targetUserId,
            formerOwnerRole,
            expiresAt: created.expiresAt.toISOString(),
          },
        });

        return { ...created, companyName: company.name, formerOwnerRole };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('برای این شرکت یا عضو مقصد یک انتقال مالکیت فعال وجود دارد.');
      }
      throw error;
    }

    try {
      await this.email.sendCompanyOwnershipTransfer(
        transfer.targetEmail,
        rawToken,
        transfer.companyName,
        transfer.formerOwnerRole,
      );
    } catch {
      await this.db.transaction(async (tx) => {
        await tx.update(companyOwnershipTransfers).set({
          status: 'delivery_failed',
          deliveryFailedAt: new Date(),
        }).where(and(
          eq(companyOwnershipTransfers.id, transfer.id),
          eq(companyOwnershipTransfers.status, 'pending'),
        ));
        await tx.insert(auditLogs).values({
          actorUserId: ownerUserId,
          action: 'company.ownership_transfer.delivery_failed',
          entityType: 'company_ownership_transfer',
          entityId: transfer.id,
          metadata: { companyId: transfer.companyId },
        });
      });
      throw new ServiceUnavailableException('ارسال درخواست انتقال مالکیت ناموفق بود؛ می‌توانید درخواست تازه‌ای ایجاد کنید.');
    }

    return {
      id: transfer.id,
      targetEmail: transfer.targetEmail,
      formerOwnerRole: transfer.formerOwnerRole,
      status: 'pending' as const,
      expiresAt: transfer.expiresAt,
    };
  }

  async revoke(ownerUserId: string, transferId: string) {
    return this.db.transaction(async (tx) => {
      const [owner] = await tx.select({ id: users.id, status: users.status }).from(users)
        .where(eq(users.id, ownerUserId))
        .for('no key update')
        .limit(1);
      if (!owner || owner.status !== 'active') throw new ForbiddenException('حساب مالک فعال نیست.');

      const [transfer] = await tx.select({
        id: companyOwnershipTransfers.id,
        companyId: companyOwnershipTransfers.companyId,
        status: companyOwnershipTransfers.status,
        expiresAt: companyOwnershipTransfers.expiresAt,
      }).from(companyOwnershipTransfers)
        .where(and(
          eq(companyOwnershipTransfers.id, transferId),
          eq(companyOwnershipTransfers.fromOwnerUserId, ownerUserId),
        ))
        .for('update')
        .limit(1);
      if (!transfer) throw new NotFoundException('درخواست انتقال پیدا نشد.');
      if (transfer.status !== 'pending') throw new ConflictException('این درخواست دیگر قابل لغو نیست.');

      const now = new Date();
      if (transfer.expiresAt <= now) {
        await tx.update(companyOwnershipTransfers).set({ status: 'expired' })
          .where(eq(companyOwnershipTransfers.id, transfer.id));
        await tx.insert(auditLogs).values({
          actorUserId: ownerUserId,
          action: 'company.ownership_transfer.expired',
          entityType: 'company_ownership_transfer',
          entityId: transfer.id,
          metadata: { companyId: transfer.companyId },
        });
        return { id: transfer.id, status: 'expired' as const };
      }

      const memberships = await tx.select({
        userId: companyMembers.userId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers)
        .where(eq(companyMembers.companyId, transfer.companyId))
        .orderBy(asc(companyMembers.userId))
        .for('update')
        .limit(MAX_COMPANY_MEMBERS + 1);
      if (memberships.length > MAX_COMPANY_MEMBERS) {
        throw new ConflictException('تعداد اعضای شرکت از حد مجاز عملیات مدیریت بیشتر است؛ بررسی دستی لازم است.');
      }
      const ownerCount = memberships.filter((item) => item.memberRole === 'owner').length;
      if (ownerCount !== 1 || !memberships.some((item) => item.userId === ownerUserId && item.memberRole === 'owner')) {
        throw new ConflictException('وضعیت مالکیت شرکت نیازمند ممیزی است؛ لغو درخواست از این نشست ممکن نیست.');
      }

      await tx.update(companyOwnershipTransfers).set({
        status: 'revoked',
        revokedAt: now,
      }).where(and(
        eq(companyOwnershipTransfers.id, transfer.id),
        eq(companyOwnershipTransfers.status, 'pending'),
      ));

      await tx.insert(auditLogs).values({
        actorUserId: ownerUserId,
        action: 'company.ownership_transfer.revoked',
        entityType: 'company_ownership_transfer',
        entityId: transfer.id,
        metadata: { companyId: transfer.companyId },
      });

      return { id: transfer.id, status: 'revoked' as const };
    });
  }

  async accept(userId: string, rawToken: string) {
    const tokenHash = hashToken(rawToken);
    const [preview] = await this.db.select({
      id: companyOwnershipTransfers.id,
      fromOwnerUserId: companyOwnershipTransfers.fromOwnerUserId,
      toUserId: companyOwnershipTransfers.toUserId,
    }).from(companyOwnershipTransfers)
      .where(eq(companyOwnershipTransfers.tokenHash, tokenHash))
      .limit(1);
    if (!preview?.fromOwnerUserId || !preview.toUserId) {
      throw new NotFoundException('درخواست انتقال معتبر یا فعالی پیدا نشد.');
    }

    const result = await this.db.transaction(async (tx) => {
      const [owner] = await tx.select({
        id: users.id,
        status: users.status,
      }).from(users)
        .where(eq(users.id, preview.fromOwnerUserId!))
        .for('no key update')
        .limit(1);
      const [target] = await tx.select({
        id: users.id,
        email: users.email,
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users)
        .where(eq(users.id, userId))
        .for('no key update')
        .limit(1);

      const [transfer] = await tx.select({
        id: companyOwnershipTransfers.id,
        companyId: companyOwnershipTransfers.companyId,
        fromOwnerUserId: companyOwnershipTransfers.fromOwnerUserId,
        toUserId: companyOwnershipTransfers.toUserId,
        targetEmail: companyOwnershipTransfers.targetEmail,
        formerOwnerRole: companyOwnershipTransfers.formerOwnerRole,
        status: companyOwnershipTransfers.status,
        expiresAt: companyOwnershipTransfers.expiresAt,
      }).from(companyOwnershipTransfers)
        .where(and(
          eq(companyOwnershipTransfers.id, preview.id),
          eq(companyOwnershipTransfers.tokenHash, tokenHash),
        ))
        .for('update')
        .limit(1);

      if (!transfer || transfer.status !== 'pending'
        || !transfer.fromOwnerUserId || !transfer.toUserId
        || transfer.fromOwnerUserId !== preview.fromOwnerUserId
        || transfer.toUserId !== userId) {
        throw new NotFoundException('درخواست انتقال معتبر یا فعالی پیدا نشد.');
      }

      const now = new Date();
      if (transfer.expiresAt <= now) {
        await tx.update(companyOwnershipTransfers).set({ status: 'expired' })
          .where(eq(companyOwnershipTransfers.id, transfer.id));
        await tx.insert(auditLogs).values({
          actorUserId: userId,
          action: 'company.ownership_transfer.expired',
          entityType: 'company_ownership_transfer',
          entityId: transfer.id,
          metadata: { companyId: transfer.companyId },
        });
        return { state: 'expired' as const };
      }

      if (!owner || owner.status !== 'active') {
        await tx.update(companyOwnershipTransfers).set({ status: 'revoked', revokedAt: now })
          .where(eq(companyOwnershipTransfers.id, transfer.id));
        await tx.insert(auditLogs).values({
          actorUserId: userId,
          action: 'company.ownership_transfer.revoked',
          entityType: 'company_ownership_transfer',
          entityId: transfer.id,
          metadata: { companyId: transfer.companyId, reason: 'owner_inactive' },
        });
        return { state: 'revoked' as const };
      }

      if (!target || target.status !== 'active' || !target.emailVerifiedAt
        || target.email.trim().toLowerCase() !== transfer.targetEmail) {
        throw new ForbiddenException('برای پذیرش انتقال باید با حساب فعال و ایمیل تأییدشدهٔ مقصد وارد شوید.');
      }

      const ownerRoles = await tx.select({ role: userRoles.role })
        .from(userRoles).where(eq(userRoles.userId, owner.id)).limit(10);
      const targetRoles = await tx.select({ role: userRoles.role })
        .from(userRoles).where(eq(userRoles.userId, userId)).limit(10);
      if (!ownerRoles.some((item) => item.role === 'employer')
        || !targetRoles.some((item) => item.role === 'employer')) {
        throw new ForbiddenException('هر دو حساب باید نقش کارفرما داشته باشند.');
      }

      const memberships = await tx.select({
        userId: companyMembers.userId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers)
        .where(eq(companyMembers.companyId, transfer.companyId))
        .orderBy(asc(companyMembers.userId))
        .for('update')
        .limit(MAX_COMPANY_MEMBERS + 1);
      if (memberships.length > MAX_COMPANY_MEMBERS) {
        throw new ConflictException('تعداد اعضای شرکت از حد مجاز عملیات مدیریت بیشتر است؛ بررسی دستی لازم است.');
      }

      const ownerCount = memberships.filter((item) => item.memberRole === 'owner').length;
      const currentOwner = memberships.find((item) =>
        item.userId === transfer.fromOwnerUserId && item.memberRole === 'owner',
      );
      const targetMembership = memberships.find((item) => item.userId === userId);
      if (ownerCount !== 1 || !currentOwner) {
        await tx.update(companyOwnershipTransfers).set({ status: 'revoked', revokedAt: now })
          .where(eq(companyOwnershipTransfers.id, transfer.id));
        await tx.insert(auditLogs).values({
          actorUserId: userId,
          action: 'company.ownership_transfer.revoked',
          entityType: 'company_ownership_transfer',
          entityId: transfer.id,
          metadata: { companyId: transfer.companyId, reason: 'owner_state_changed' },
        });
        return { state: 'revoked' as const };
      }
      if (!targetMembership
        || (targetMembership.memberRole !== 'recruiter' && targetMembership.memberRole !== 'viewer')) {
        await tx.update(companyOwnershipTransfers).set({ status: 'revoked', revokedAt: now })
          .where(eq(companyOwnershipTransfers.id, transfer.id));
        await tx.insert(auditLogs).values({
          actorUserId: userId,
          action: 'company.ownership_transfer.revoked',
          entityType: 'company_ownership_transfer',
          entityId: transfer.id,
          metadata: { companyId: transfer.companyId, reason: 'target_membership_changed' },
        });
        return { state: 'revoked' as const };
      }

      const [demotedOwner] = await tx.update(companyMembers).set({
        memberRole: transfer.formerOwnerRole,
      }).where(and(
        eq(companyMembers.companyId, transfer.companyId),
        eq(companyMembers.userId, transfer.fromOwnerUserId),
        eq(companyMembers.memberRole, 'owner'),
      )).returning({ userId: companyMembers.userId });
      if (!demotedOwner) throw new ConflictException('مالک فعلی هم‌زمان تغییر کرده است.');

      const [promotedTarget] = await tx.update(companyMembers).set({
        memberRole: 'owner',
      }).where(and(
        eq(companyMembers.companyId, transfer.companyId),
        eq(companyMembers.userId, userId),
        eq(companyMembers.memberRole, targetMembership.memberRole),
      )).returning({ userId: companyMembers.userId });
      if (!promotedTarget) throw new ConflictException('عضو مقصد هم‌زمان تغییر کرده است.');

      const revokedInvitations = await tx.update(companyInvitations).set({
        status: 'revoked',
        revokedAt: now,
      }).where(and(
        eq(companyInvitations.companyId, transfer.companyId),
        eq(companyInvitations.status, 'pending'),
      )).returning({ id: companyInvitations.id });

      await tx.update(companyOwnershipTransfers).set({
        status: 'accepted',
        acceptedAt: now,
      }).where(and(
        eq(companyOwnershipTransfers.id, transfer.id),
        eq(companyOwnershipTransfers.status, 'pending'),
      ));

      await tx.insert(notifications).values([
        {
          userId: transfer.fromOwnerUserId,
          type: 'company_ownership_transferred',
          title: 'مالکیت شرکت منتقل شد',
          body: 'نقش مالکیت شما به نقش انتخاب‌شده در درخواست انتقال تغییر کرد.',
          data: { companyId: transfer.companyId, newOwnerUserId: userId },
        },
        {
          userId,
          type: 'company_ownership_received',
          title: 'شما مالک شرکت شدید',
          body: 'درخواست انتقال مالکیت شرکت با موفقیت پذیرفته شد.',
          data: { companyId: transfer.companyId, formerOwnerUserId: transfer.fromOwnerUserId },
        },
      ]);

      await tx.insert(auditLogs).values({
        actorUserId: userId,
        action: 'company.ownership_transfer.accepted',
        entityType: 'company_ownership_transfer',
        entityId: transfer.id,
        metadata: {
          companyId: transfer.companyId,
          formerOwnerUserId: transfer.fromOwnerUserId,
          newOwnerUserId: userId,
          formerOwnerRole: transfer.formerOwnerRole,
          pendingInvitationsRevoked: revokedInvitations.length,
        },
      });

      return { state: 'accepted' as const, companyId: transfer.companyId, formerOwnerRole: transfer.formerOwnerRole };
    });

    if (result.state === 'expired') throw new NotFoundException('درخواست انتقال منقضی شده است.');
    if (result.state === 'revoked') throw new ConflictException('وضعیت مالکیت یا عضویت تغییر کرده و درخواست انتقال لغو شد.');
    return { companyId: result.companyId, status: 'accepted' as const, formerOwnerRole: result.formerOwnerRole };
  }
}
