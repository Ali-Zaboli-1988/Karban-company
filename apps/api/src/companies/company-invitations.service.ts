import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, desc, eq, lte } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  auditLogs,
  companies,
  companyInvitations,
  companyMembers,
  users,
  userRoles,
} from '../database/schema.js';
import { EmailService } from '../email/email.service.js';

export type CompanyInvitationRole = 'recruiter' | 'viewer';

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LIST_SIZE = 100;

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { code?: unknown; cause?: unknown };
  if (candidate.code === '23505') return true;
  return candidate.cause !== undefined && candidate.cause !== error
    ? isUniqueViolation(candidate.cause)
    : false;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

@Injectable()
export class CompanyInvitationsService {
  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly email: EmailService,
  ) {}

  async create(ownerUserId: string, emailAddress: string, role: CompanyInvitationRole) {
    const normalizedEmail = emailAddress.trim().toLowerCase();
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = hashToken(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS);

    let invitation: {
      id: string;
      companyId: string;
      companyName: string;
      email: string;
      memberRole: CompanyInvitationRole;
      expiresAt: Date;
    };

    try {
      invitation = await this.db.transaction(async (tx) => {
        const [ownerMembership] = await tx.select({
          companyId: companyMembers.companyId,
          memberRole: companyMembers.memberRole,
          companyName: companies.name,
        }).from(companyMembers)
          .innerJoin(companies, eq(companyMembers.companyId, companies.id))
          .where(eq(companyMembers.userId, ownerUserId))
          .for('update')
          .limit(1);

        if (!ownerMembership) throw new NotFoundException('شرکت پیدا نشد.');
        if (ownerMembership.memberRole !== 'owner') {
          throw new ForbiddenException('فقط مالک شرکت می‌تواند عضو دعوت کند.');
        }

        await tx.update(companyInvitations).set({ status: 'expired' }).where(and(
          eq(companyInvitations.companyId, ownerMembership.companyId),
          eq(companyInvitations.email, normalizedEmail),
          eq(companyInvitations.status, 'pending'),
          lte(companyInvitations.expiresAt, now),
        ));

        const [existingUser] = await tx.select({ id: users.id })
          .from(users).where(eq(users.email, normalizedEmail)).limit(1);
        if (existingUser) {
          const [existingMembership] = await tx.select({ userId: companyMembers.userId })
            .from(companyMembers).where(eq(companyMembers.userId, existingUser.id)).limit(1);
          if (existingMembership) {
            throw new ConflictException('این حساب هم‌اکنون عضو یک شرکت است.');
          }
        }

        const [created] = await tx.insert(companyInvitations).values({
          companyId: ownerMembership.companyId,
          invitedByUserId: ownerUserId,
          email: normalizedEmail,
          memberRole: role,
          tokenHash,
          status: 'pending',
          expiresAt,
        }).returning({
          id: companyInvitations.id,
          companyId: companyInvitations.companyId,
          email: companyInvitations.email,
          memberRole: companyInvitations.memberRole,
          expiresAt: companyInvitations.expiresAt,
        });

        await tx.insert(auditLogs).values({
          actorUserId: ownerUserId,
          action: 'company.invitation.created',
          entityType: 'company_invitation',
          entityId: created.id,
          metadata: { companyId: ownerMembership.companyId, memberRole: role },
        });

        return { ...created, memberRole: role, companyName: ownerMembership.companyName };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('برای این نشانی ایمیل دعوت فعالی وجود دارد یا حساب قبلاً عضو یک شرکت شده است.');
      }
      throw error;
    }

    try {
      await this.email.sendCompanyInvitation(
        invitation.email,
        rawToken,
        invitation.companyName,
        invitation.memberRole,
      );
    } catch {
      await this.db.transaction(async (tx) => {
        await tx.update(companyInvitations).set({
          status: 'delivery_failed',
          deliveryFailedAt: new Date(),
        }).where(and(
          eq(companyInvitations.id, invitation.id),
          eq(companyInvitations.status, 'pending'),
        ));
        await tx.insert(auditLogs).values({
          actorUserId: ownerUserId,
          action: 'company.invitation.delivery_failed',
          entityType: 'company_invitation',
          entityId: invitation.id,
          metadata: { companyId: invitation.companyId },
        });
      });
      throw new ServiceUnavailableException('ارسال دعوت‌نامه انجام نشد؛ می‌توانید دعوت تازه‌ای ایجاد کنید.');
    }

    return {
      id: invitation.id,
      email: invitation.email,
      memberRole: invitation.memberRole,
      status: 'pending' as const,
      expiresAt: invitation.expiresAt,
    };
  }

  async list(ownerUserId: string) {
    const [membership] = await this.db.select({
      companyId: companyMembers.companyId,
      memberRole: companyMembers.memberRole,
    }).from(companyMembers)
      .where(eq(companyMembers.userId, ownerUserId))
      .limit(1);
    if (!membership) throw new NotFoundException('شرکت پیدا نشد.');
    if (membership.memberRole !== 'owner') {
      throw new ForbiddenException('فقط مالک شرکت می‌تواند دعوت‌ها را مشاهده کند.');
    }

    const now = new Date();
    const rows = await this.db.select({
      id: companyInvitations.id,
      email: companyInvitations.email,
      memberRole: companyInvitations.memberRole,
      status: companyInvitations.status,
      expiresAt: companyInvitations.expiresAt,
      createdAt: companyInvitations.createdAt,
      acceptedAt: companyInvitations.acceptedAt,
      revokedAt: companyInvitations.revokedAt,
    }).from(companyInvitations)
      .where(eq(companyInvitations.companyId, membership.companyId))
      .orderBy(desc(companyInvitations.createdAt))
      .limit(MAX_LIST_SIZE);

    return rows.map((row) => ({
      ...row,
      status: row.status === 'pending' && row.expiresAt <= now ? 'expired' : row.status,
    }));
  }

  async revoke(ownerUserId: string, invitationId: string) {
    return this.db.transaction(async (tx) => {
      const [membership] = await tx.select({
        companyId: companyMembers.companyId,
        memberRole: companyMembers.memberRole,
      }).from(companyMembers)
        .where(eq(companyMembers.userId, ownerUserId))
        .for('update')
        .limit(1);
      if (!membership) throw new NotFoundException('شرکت پیدا نشد.');
      if (membership.memberRole !== 'owner') {
        throw new ForbiddenException('فقط مالک شرکت می‌تواند دعوت را لغو کند.');
      }

      const [invitation] = await tx.select({
        id: companyInvitations.id,
        status: companyInvitations.status,
        expiresAt: companyInvitations.expiresAt,
      }).from(companyInvitations)
        .where(and(
          eq(companyInvitations.id, invitationId),
          eq(companyInvitations.companyId, membership.companyId),
        ))
        .for('update')
        .limit(1);
      if (!invitation) throw new NotFoundException('دعوت پیدا نشد.');
      if (invitation.status !== 'pending') {
        throw new ConflictException('این دعوت دیگر قابل لغو نیست.');
      }

      const now = new Date();
      const nextStatus = invitation.expiresAt <= now ? 'expired' : 'revoked';
      await tx.update(companyInvitations).set({
        status: nextStatus,
        ...(nextStatus === 'revoked' ? { revokedAt: now } : {}),
      }).where(eq(companyInvitations.id, invitation.id));

      await tx.insert(auditLogs).values({
        actorUserId: ownerUserId,
        action: nextStatus === 'revoked' ? 'company.invitation.revoked' : 'company.invitation.expired',
        entityType: 'company_invitation',
        entityId: invitation.id,
        metadata: { companyId: membership.companyId },
      });

      return { id: invitation.id, status: nextStatus };
    });
  }

  async accept(userId: string, rawToken: string) {
    const tokenHash = hashToken(rawToken);
    const result = await this.db.transaction(async (tx) => {
      const [invitation] = await tx.select({
        id: companyInvitations.id,
        companyId: companyInvitations.companyId,
        email: companyInvitations.email,
        memberRole: companyInvitations.memberRole,
        status: companyInvitations.status,
        expiresAt: companyInvitations.expiresAt,
      }).from(companyInvitations)
        .where(eq(companyInvitations.tokenHash, tokenHash))
        .for('update')
        .limit(1);

      if (!invitation || invitation.status !== 'pending') {
        throw new NotFoundException('دعوت معتبر یا فعالی پیدا نشد.');
      }

      const now = new Date();
      if (invitation.expiresAt <= now) {
        await tx.update(companyInvitations).set({ status: 'expired' })
          .where(eq(companyInvitations.id, invitation.id));
        await tx.insert(auditLogs).values({
          actorUserId: userId,
          action: 'company.invitation.expired',
          entityType: 'company_invitation',
          entityId: invitation.id,
          metadata: { companyId: invitation.companyId },
        });
        return { expired: true as const };
      }

      const [user] = await tx.select({
        email: users.email,
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users)
        .where(eq(users.id, userId))
        .for('update')
        .limit(1);

      const roles = user
        ? await tx.select({ role: userRoles.role }).from(userRoles).where(eq(userRoles.userId, userId)).limit(10)
        : [];
      const hasEmployerRole = roles.some((membership) => membership.role === 'employer');
      if (!user
        || !hasEmployerRole
        || user.status !== 'active'
        || user.emailVerifiedAt === null
        || user.email.trim().toLowerCase() !== invitation.email) {
        throw new ForbiddenException('برای پذیرش دعوت باید با حساب کارفرمایی فعال و ایمیل تأییدشدهٔ دعوت‌شده وارد شوید.');
      }

      await tx.insert(companyMembers).values({
        companyId: invitation.companyId,
        userId,
        memberRole: invitation.memberRole,
      });

      await tx.update(companyInvitations).set({
        status: 'accepted',
        acceptedAt: now,
        acceptedByUserId: userId,
      }).where(and(
        eq(companyInvitations.id, invitation.id),
        eq(companyInvitations.status, 'pending'),
      ));

      await tx.insert(auditLogs).values({
        actorUserId: userId,
        action: 'company.invitation.accepted',
        entityType: 'company_invitation',
        entityId: invitation.id,
        metadata: { companyId: invitation.companyId, memberRole: invitation.memberRole },
      });

      return {
        expired: false as const,
        companyId: invitation.companyId,
        memberRole: invitation.memberRole,
      };
    }).catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new ConflictException('این حساب قبلاً عضو یک شرکت شده است.');
      }
      throw error;
    });

    if (result.expired) throw new NotFoundException('دعوت منقضی شده است.');
    return { companyId: result.companyId, memberRole: result.memberRole };
  }
}
