import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  applications,
  auditLogs,
  companyMembers,
  companyOwnershipTransfers,
  conversationMembers,
  conversations,
  jobs,
  notifications,
  users,
} from '../database/schema.js';

const MAX_MEMBER_LIST = 200;
const MAX_COMPANY_MEMBERS_FOR_MUTATION = 1_000;

@Injectable()
export class CompanyMembersService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async list(ownerUserId: string) {
    const [ownerMembership] = await this.db.select({
      companyId: companyMembers.companyId,
      memberRole: companyMembers.memberRole,
    }).from(companyMembers)
      .where(eq(companyMembers.userId, ownerUserId))
      .limit(1);
    if (!ownerMembership) throw new NotFoundException('شرکت پیدا نشد.');
    if (ownerMembership.memberRole !== 'owner') {
      throw new ForbiddenException('فقط مالک شرکت می‌تواند فهرست اعضا را مشاهده کند.');
    }

    return this.db.select({
      userId: companyMembers.userId,
      email: users.email,
      memberRole: companyMembers.memberRole,
      userStatus: users.status,
      joinedAt: companyMembers.createdAt,
    }).from(companyMembers)
      .innerJoin(users, eq(companyMembers.userId, users.id))
      .where(eq(companyMembers.companyId, ownerMembership.companyId))
      .orderBy(asc(companyMembers.createdAt), asc(companyMembers.userId))
      .limit(MAX_MEMBER_LIST);
  }

  async remove(ownerUserId: string, targetUserId: string) {
    if (ownerUserId === targetUserId) {
      throw new ConflictException('مالک نمی‌تواند خودش را از شرکت حذف کند؛ برای خروج باید ابتدا مالکیت منتقل شود.');
    }

    return this.db.transaction(async (tx) => {
      const [ownerMembershipHint] = await tx.select({
        companyId: companyMembers.companyId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers).where(eq(companyMembers.userId, ownerUserId)).limit(1);
      if (!ownerMembershipHint) throw new NotFoundException('شرکت پیدا نشد.');
      if (ownerMembershipHint.memberRole !== 'owner') {
        throw new ForbiddenException('فقط مالک شرکت می‌تواند عضو را حذف کند.');
      }

      const [ownerAccount] = await tx.select({ id: users.id }).from(users)
        .where(eq(users.id, ownerUserId)).for('no key update').limit(1);
      if (!ownerAccount) throw new NotFoundException('حساب مالک پیدا نشد.');
      const [targetAccount] = await tx.select({ id: users.id }).from(users)
        .where(eq(users.id, targetUserId)).for('no key update').limit(1);
      if (!targetAccount) throw new NotFoundException('حساب عضو پیدا نشد.');

      const [pendingTransfer] = await tx.select({
        id: companyOwnershipTransfers.id,
        expiresAt: companyOwnershipTransfers.expiresAt,
      }).from(companyOwnershipTransfers)
        .where(and(
          eq(companyOwnershipTransfers.companyId, ownerMembershipHint.companyId),
          eq(companyOwnershipTransfers.toUserId, targetUserId),
          eq(companyOwnershipTransfers.status, 'pending'),
        ))
        .for('update')
        .limit(1);
      if (pendingTransfer) {
        const now = new Date();
        const nextStatus = pendingTransfer.expiresAt <= now ? 'expired' : 'revoked';
        await tx.update(companyOwnershipTransfers).set({
          status: nextStatus,
          ...(nextStatus === 'revoked' ? { revokedAt: now } : {}),
        }).where(and(
          eq(companyOwnershipTransfers.id, pendingTransfer.id),
          eq(companyOwnershipTransfers.status, 'pending'),
        ));
        await tx.insert(auditLogs).values({
          actorUserId: ownerUserId,
          action: nextStatus === 'revoked' ? 'company.ownership_transfer.revoked' : 'company.ownership_transfer.expired',
          entityType: 'company_ownership_transfer',
          entityId: pendingTransfer.id,
          metadata: { companyId: ownerMembershipHint.companyId, reason: 'target_member_removed' },
        });
      }

      const memberships = await tx.select({
        companyId: companyMembers.companyId,
        userId: companyMembers.userId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers)
        .where(sql`${companyMembers.companyId} = (
          SELECT company_id FROM company_members WHERE user_id = ${ownerUserId}
        )`)
        .orderBy(asc(companyMembers.userId))
        .for('update')
        .limit(MAX_COMPANY_MEMBERS_FOR_MUTATION + 1);
      if (memberships.length > MAX_COMPANY_MEMBERS_FOR_MUTATION) {
        throw new ConflictException('تعداد اعضای شرکت از حد مجاز عملیات مدیریت بیشتر است؛ بررسی دستی لازم است.');
      }

      const ownerMembership = memberships.find((member) => member.userId === ownerUserId);
      if (!ownerMembership) throw new NotFoundException('شرکت پیدا نشد.');
      if (ownerMembership.memberRole !== 'owner') {
        throw new ForbiddenException('فقط مالک شرکت می‌تواند عضو را حذف کند.');
      }

      const ownerCount = memberships.filter((member) => member.memberRole === 'owner').length;
      if (ownerCount !== 1) {
        throw new ConflictException('وضعیت مالکیت شرکت نیازمند ممیزی و تعیین تکلیف است؛ حذف عضو فعلاً مسدود است.');
      }

      const targetMembership = memberships.find((member) => member.userId === targetUserId);
      if (!targetMembership) throw new NotFoundException('عضو شرکت پیدا نشد.');
      if (targetMembership.memberRole === 'owner') {
        throw new ConflictException('حذف مالک از مسیر حذف عضو مجاز نیست؛ ابتدا انتقال مالکیت را انجام دهید.');
      }
      if (targetMembership.memberRole !== 'recruiter' && targetMembership.memberRole !== 'viewer') {
        throw new ConflictException('نقش عضو ناشناخته است؛ عملیات به‌صورت امن متوقف شد.');
      }

      const revokedConversationMemberships = await tx.delete(conversationMembers)
        .where(and(
          eq(conversationMembers.userId, targetUserId),
          sql`${conversationMembers.conversationId} IN (
            SELECT conv.id
            FROM ${conversations} AS conv
            INNER JOIN ${applications} AS app ON app.id = conv.application_id
            INNER JOIN ${jobs} AS job ON job.id = app.job_id
            WHERE job.company_id = ${ownerMembership.companyId}
              AND app.candidate_id <> ${targetUserId}
          )`,
        ))
        .returning({ conversationId: conversationMembers.conversationId });

      const [removed] = await tx.delete(companyMembers).where(and(
        eq(companyMembers.companyId, ownerMembership.companyId),
        eq(companyMembers.userId, targetUserId),
        eq(companyMembers.memberRole, targetMembership.memberRole),
      )).returning({ userId: companyMembers.userId });
      if (!removed) throw new ConflictException('عضویت هم‌زمان تغییر کرده است؛ فهرست اعضا را دوباره بارگذاری کنید.');

      await tx.insert(notifications).values({
        userId: targetUserId,
        type: 'company_membership_removed',
        title: 'دسترسی شما به شرکت پایان یافت',
        body: 'عضویت شما در یک شرکت کاربان لغو شده است.',
        data: { companyId: ownerMembership.companyId },
      });

      await tx.insert(auditLogs).values({
        actorUserId: ownerUserId,
        action: 'company.member.removed',
        entityType: 'company_member',
        entityId: targetUserId,
        metadata: {
          companyId: ownerMembership.companyId,
          removedRole: targetMembership.memberRole,
          conversationMembershipsRevoked: revokedConversationMemberships.length,
        },
      });

      return {
        userId: targetUserId,
        status: 'removed' as const,
        conversationMembershipsRevoked: revokedConversationMemberships.length,
      };
    });
  }
}
