import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Inject } from '@nestjs/common';
import { and, desc, eq, gt, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  users,
  candidateProfiles,
  refreshSessions,
  emailVerificationTokens,
  passwordResetTokens,
  userRoles,
  auditLogs,
  userMfa,
  mfaLoginChallenges,
  mfaRecoveryCodes,
  deletionRequests,
  companyMembers,
} from '../database/schema.js';
import {
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  parseMfaEncryptionKey,
  verifyTotpCode,
} from './mfa-crypto.js';
import type { RegisterDto } from './dto/register.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { EmailService } from '../email/email.service.js';
import type { AppRole } from './roles.decorator.js';
import type { AccountDeletionProofDto } from './dto/account-deletion-proof.dto.js';
import type { AccountDeletionRecoveryDto } from './dto/account-deletion-recovery.dto.js';

export const REFRESH_COOKIE = 'karban_refresh';
const VERIFY_HOURS = 24;
const RESET_MINUTES = 30;
const RESET_REQUEST_COOLDOWN_MS = 60_000;
const GENERIC_RESET_MESSAGE = 'اگر حساب فعالی با این ایمیل وجود داشته باشد، راهنمای بازیابی ارسال خواهد شد.';
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=1$qT/AiR3YrRYJzHPhWI9CGQ$ABgQQh1Id1Lcy/uOusBeof6lzzkmKgh+aPvELabZl6Y';
const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const MFA_MAX_ATTEMPTS = 5;
const MFA_RECOVERY_CODE_COUNT = 10;
const PRIVILEGED_ROLES: AppRole[] = ['admin', 'support'];

type AuthMetadata = { userAgent?: string; ipAddress?: string };
type MfaChallengeResult = {
  mfaRequired: true;
  mfaSetupRequired: boolean;
  challengeToken: string;
  expiresInSeconds: number;
};
type AuthenticatedLoginResult = {
  mfaRequired?: false;
  accessToken: string;
  refreshToken: string;
  user: Awaited<ReturnType<AuthService['getUser']>>;
};
type LoginResult = MfaChallengeResult | AuthenticatedLoginResult;
type MfaCompletionResult = {
  accessToken: string;
  refreshToken: string;
  user: Awaited<ReturnType<AuthService['getUser']>>;
  recoveryCodes?: string[];
};
export type AuthTransaction = Parameters<Parameters<KarbanDatabase['transaction']>[0]>[0];

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}
function normalizePhone(value?: string): string | undefined {
  if (!value) return undefined;
  const digits = value.replace(/\D/g, '');
  if (digits.startsWith('0098')) return '+' + digits.slice(2);
  if (digits.startsWith('98')) return '+' + digits;
  if (digits.startsWith('0')) return '+98' + digits.slice(1);
  return '+98' + digits;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly email: EmailService,
  ) {}

  async register(input: RegisterDto): Promise<{ message: string; devVerificationToken?: string }> {
    const email = normalizeEmail(input.email);
    const existing = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length) throw new ConflictException('این ایمیل قبلاً ثبت شده است. وارد حساب قبلی شوید و نقش موردنظر را از داشبورد فعال کنید.');
    if (input.role === 'candidate' && !input.fullName?.trim()) {
      throw new ConflictException('برای ساخت حساب کارجو، نام و نام خانوادگی الزامی است.');
    }

    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 1,
    });

    let created: { id: string; rawToken: string };
    try {
      [created] = await this.db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({
          email,
          phone: normalizePhone(input.phone),
          passwordHash,
          role: input.role,
          status: 'pending',
        }).returning({ id: users.id });

        await tx.insert(userRoles).values({ userId: user.id, role: input.role });

        if (input.role === 'candidate') {
          await tx.insert(candidateProfiles).values({
            userId: user.id,
            fullName: input.fullName!.trim(),
            isPublic: false,
          });
        }

        const rawToken = randomBytes(32).toString('base64url');
        await tx.insert(emailVerificationTokens).values({
          userId: user.id,
          tokenHash: sha256(rawToken),
          expiresAt: new Date(Date.now() + VERIFY_HOURS * 60 * 60 * 1000),
        });
        return [{ id: user.id, rawToken }];
      });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
        throw new ConflictException('ایمیل یا شماره موبایل قبلاً ثبت شده است.');
      }
      throw error;
    }

    if (this.isDevelopmentMode()) {
      return {
        message: 'حساب ایجاد شد. در محیط توسعه، از دکمه تأیید آزمایشی استفاده کنید.',
        devVerificationToken: created.rawToken,
      };
    }
    await this.email.sendVerification(email, created.rawToken);
    return { message: 'حساب ایجاد شد. پیوند فعال‌سازی به ایمیل شما ارسال شد.' };
  }

  async resendVerification(input: ResendVerificationDto): Promise<{ message: string; devVerificationToken?: string }> {
    const email = normalizeEmail(input.email);
    const [user] = await this.db.select({ id: users.id })
      .from(users).where(eq(users.email, email)).limit(1);

    if (!user) {
      return { message: 'اگر حساب نیازمند تأیید باشد، پیوند جدید ارسال خواهد شد.' };
    }

    const rawToken = randomBytes(32).toString('base64url');
    const created = await this.db.transaction(async (tx) => {
      const [account] = await tx.select({
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users).where(eq(users.id, user.id)).for('update').limit(1);
      if (!account || account.status !== 'pending' || account.emailVerifiedAt) return false;

      const now = new Date();
      await tx.update(emailVerificationTokens)
        .set({ consumedAt: now })
        .where(and(eq(emailVerificationTokens.userId, user.id), isNull(emailVerificationTokens.consumedAt)));
      await tx.insert(emailVerificationTokens).values({
        userId: user.id,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(now.getTime() + VERIFY_HOURS * 60 * 60 * 1000),
      });
      return true;
    });

    if (!created) {
      return { message: 'اگر حساب نیازمند تأیید باشد، پیوند جدید ارسال خواهد شد.' };
    }
    if (this.isDevelopmentMode()) {
      return {
        message: 'پیوند آزمایشی جدید صادر شد.',
        devVerificationToken: rawToken,
      };
    }
    await this.email.sendVerification(email, rawToken);
    return { message: 'اگر حساب نیازمند تأیید باشد، پیوند جدید ارسال خواهد شد.' };
  }

  async verifyEmail(token: string): Promise<{ message: string }> {
    const [record] = await this.db.select().from(emailVerificationTokens)
      .where(and(
        eq(emailVerificationTokens.tokenHash, sha256(token)),
        isNull(emailVerificationTokens.consumedAt),
        gt(emailVerificationTokens.expiresAt, new Date()),
      )).limit(1);
    if (!record) throw new UnauthorizedException('پیوند تأیید نامعتبر یا منقضی شده است.');

    await this.db.transaction(async (tx) => {
      const [account] = await tx.select({
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users).where(eq(users.id, record.userId)).for('update').limit(1);
      if (!account || account.status !== 'pending' || account.emailVerifiedAt) {
        throw new UnauthorizedException('حساب برای تأیید ایمیل در دسترس نیست.');
      }

      const now = new Date();
      const [consumed] = await tx.update(emailVerificationTokens)
        .set({ consumedAt: now })
        .where(and(
          eq(emailVerificationTokens.id, record.id),
          eq(emailVerificationTokens.userId, record.userId),
          isNull(emailVerificationTokens.consumedAt),
          gt(emailVerificationTokens.expiresAt, now),
        ))
        .returning({ id: emailVerificationTokens.id });
      if (!consumed) throw new UnauthorizedException('این پیوند قبلاً استفاده شده یا منقضی شده است.');

      const [updatedUser] = await tx.update(users)
        .set({ status: 'active', emailVerifiedAt: now, updatedAt: now })
        .where(and(
          eq(users.id, record.userId),
          eq(users.status, 'pending'),
          isNull(users.emailVerifiedAt),
        ))
        .returning({ id: users.id });
      if (!updatedUser) throw new UnauthorizedException('حساب برای تأیید ایمیل در دسترس نیست.');
    });
    return { message: 'ایمیل با موفقیت تأیید شد. اکنون می‌توانید وارد شوید.' };
  }

  async requestPasswordReset(input: { email: string }): Promise<{ message: string; devResetToken?: string }> {
    const email = normalizeEmail(input.email);
    const [user] = await this.db.select({ id: users.id })
      .from(users).where(eq(users.email, email)).limit(1);
    if (!user) return { message: GENERIC_RESET_MESSAGE };

    const rawToken = randomBytes(32).toString('base64url');
    const created = await this.db.transaction(async (tx) => {
      const [account] = await tx.select({
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users).where(eq(users.id, user.id)).for('update').limit(1);
      if (!account || account.status !== 'active' || !account.emailVerifiedAt) return false;

      const cooldownSince = new Date(Date.now() - RESET_REQUEST_COOLDOWN_MS);
      const [recentRequest] = await tx.select({ id: passwordResetTokens.id })
        .from(passwordResetTokens)
        .where(and(eq(passwordResetTokens.userId, user.id), gt(passwordResetTokens.createdAt, cooldownSince)))
        .limit(1);
      if (recentRequest) return false;

      const now = new Date();
      await tx.update(passwordResetTokens)
        .set({ consumedAt: now })
        .where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.consumedAt)));
      await tx.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(now.getTime() + RESET_MINUTES * 60 * 1000),
      });
      return true;
    });

    if (!created) return { message: GENERIC_RESET_MESSAGE };
    if (this.isDevelopmentMode()) {
      return { message: GENERIC_RESET_MESSAGE, devResetToken: rawToken };
    }

    try {
      await this.email.sendPasswordReset(email, rawToken);
    } catch {
      this.logger.error('Password reset email delivery failed. Check SMTP configuration and provider health.');
    }
    return { message: GENERIC_RESET_MESSAGE };
  }

  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    const [record] = await this.db.select({
      id: passwordResetTokens.id,
      userId: passwordResetTokens.userId,
    }).from(passwordResetTokens)
      .where(and(
        eq(passwordResetTokens.tokenHash, sha256(token)),
        isNull(passwordResetTokens.consumedAt),
        gt(passwordResetTokens.expiresAt, new Date()),
      )).limit(1);
    if (!record) throw new UnauthorizedException('پیوند بازیابی نامعتبر یا منقضی شده است.');

    const passwordHash = await argon2.hash(newPassword, {
      type: argon2.argon2id,
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 1,
    });
    const now = new Date();

    await this.db.transaction(async (tx) => {
      const [account] = await tx.select({
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users).where(eq(users.id, record.userId)).for('update').limit(1);
      if (!account || account.status !== 'active' || !account.emailVerifiedAt) {
        throw new UnauthorizedException('حساب برای بازیابی در دسترس نیست.');
      }

      const [consumed] = await tx.update(passwordResetTokens)
        .set({ consumedAt: now })
        .where(and(
          eq(passwordResetTokens.id, record.id),
          isNull(passwordResetTokens.consumedAt),
          gt(passwordResetTokens.expiresAt, now),
        )).returning({ id: passwordResetTokens.id });
      if (!consumed) throw new UnauthorizedException('پیوند بازیابی قبلاً استفاده شده یا منقضی شده است.');

      // A concurrent reset request may have created another valid token before
      // the cooldown check completed. A successful reset invalidates every token.
      await tx.update(passwordResetTokens)
        .set({ consumedAt: now })
        .where(and(
          eq(passwordResetTokens.userId, record.userId),
          isNull(passwordResetTokens.consumedAt),
        ));

      const [updatedUser] = await tx.update(users)
        .set({ passwordHash, updatedAt: now })
        .where(and(
          eq(users.id, record.userId),
          eq(users.status, 'active'),
          isNotNull(users.emailVerifiedAt),
        )).returning({ id: users.id });
      if (!updatedUser) throw new UnauthorizedException('حساب برای بازیابی در دسترس نیست.');

      await tx.update(refreshSessions)
        .set({ revokedAt: now })
        .where(and(eq(refreshSessions.userId, record.userId), isNull(refreshSessions.revokedAt)));
      await tx.update(mfaLoginChallenges)
        .set({ consumedAt: now })
        .where(and(
          eq(mfaLoginChallenges.userId, record.userId),
          isNull(mfaLoginChallenges.consumedAt),
        ));
      await tx.insert(auditLogs).values({
        actorUserId: record.userId,
        action: 'auth.password_reset',
        entityType: 'user',
        entityId: record.userId,
        metadata: { sessionsRevoked: true },
      });
    });

    return { message: 'گذرواژه با موفقیت تغییر کرد. برای ادامه، دوباره وارد شوید.' };
  }

  async getAccountDeletionRequest(userId: string) {
    const [request] = await this.db.select({
      id: deletionRequests.id,
      status: deletionRequests.status,
      requestedAt: deletionRequests.requestedAt,
      scheduledFor: deletionRequests.scheduledFor,
      cancelledAt: deletionRequests.cancelledAt,
    }).from(deletionRequests)
      .where(and(
        eq(deletionRequests.subjectType, 'user'),
        eq(deletionRequests.subjectId, userId),
      ))
      .orderBy(desc(deletionRequests.createdAt))
      .limit(1);
    return request ?? null;
  }

  async requestAccountDeletion(userId: string, sessionId: string, proof: AccountDeletionProofDto) {
    const now = new Date();
    try {
      return await this.db.transaction(async (tx) => {
        await this.verifyAccountDeletionProof(tx, userId, proof, now);
        const [companyMembership] = await tx.select({ companyId: companyMembers.companyId })
          .from(companyMembers)
          .where(eq(companyMembers.userId, userId))
          .for('update')
          .limit(1);
        if (companyMembership) {
          throw new ConflictException(
            'حساب شما هنوز به یک شرکت متصل است. پیش از درخواست حذف حساب، وضعیت عضویت و مالکیت شرکت را از طریق انتقال مالکیت یا پشتیبانی تعیین تکلیف کنید.',
          );
        }

        const [existing] = await tx.select({ id: deletionRequests.id })
          .from(deletionRequests)
          .where(and(
            eq(deletionRequests.subjectType, 'user'),
            eq(deletionRequests.subjectId, userId),
            or(
              eq(deletionRequests.status, 'requested'),
              eq(deletionRequests.status, 'cooling_off'),
              eq(deletionRequests.status, 'queued'),
              eq(deletionRequests.status, 'purging'),
              eq(deletionRequests.status, 'on_hold'),
              eq(deletionRequests.status, 'retryable_failure'),
            ),
          ))
          .limit(1);
        if (existing) throw new ConflictException('برای این حساب درخواست حذف فعال وجود دارد.');

        const [created] = await tx.insert(deletionRequests).values({
          subjectType: 'user',
          subjectId: userId,
          requestedByUserId: userId,
          status: 'requested',
          reasonCode: 'user_requested',
          requestedAt: now,
          scheduledFor: now,
        }).returning({
          id: deletionRequests.id,
          status: deletionRequests.status,
          requestedAt: deletionRequests.requestedAt,
          scheduledFor: deletionRequests.scheduledFor,
        });
        await tx.update(refreshSessions).set({ revokedAt: now })
          .where(and(
            eq(refreshSessions.userId, userId),
            ne(refreshSessions.id, sessionId),
            isNull(refreshSessions.revokedAt),
          ));
        const [pendingAccount] = await tx.update(users)
          .set({ status: 'deletion_pending', updatedAt: now })
          .where(and(eq(users.id, userId), eq(users.status, 'active')))
          .returning({ id: users.id });
        if (!pendingAccount) throw new ConflictException('وضعیت حساب هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
        await tx.update(candidateProfiles).set({ isPublic: false, updatedAt: now })
          .where(eq(candidateProfiles.userId, userId));
        await this.consumeMfaChallengesForUser(tx, userId, now);
        await tx.insert(auditLogs).values({
          actorUserId: userId,
          action: 'account.deletion_requested',
          entityType: 'user',
          entityId: userId,
          metadata: { requestId: created.id, status: created.status },
        });
        return created;
      });
    } catch (error) {
      if (
        typeof error === 'object' && error !== null &&
        'code' in error && error.code === '23505'
      ) {
        throw new ConflictException('برای این حساب درخواست حذف فعال وجود دارد.');
      }
      throw error;
    }
  }

  async cancelAccountDeletion(userId: string, proof: AccountDeletionProofDto) {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      await this.verifyAccountDeletionProof(tx, userId, proof, now, true);
      const [request] = await tx.select({ id: deletionRequests.id, status: deletionRequests.status })
        .from(deletionRequests)
        .where(and(
          eq(deletionRequests.subjectType, 'user'),
          eq(deletionRequests.subjectId, userId),
          eq(deletionRequests.status, 'requested'),
        ))
        .for('update')
        .limit(1);
      if (!request) throw new ConflictException('درخواست فعالی برای لغو وجود ندارد یا وارد مرحلهٔ غیرقابل‌لغو شده است.');

      const [cancelled] = await tx.update(deletionRequests).set({
        status: 'cancelled',
        cancelledAt: now,
        updatedAt: now,
        version: sql`${deletionRequests.version} + 1`,
      }).where(and(
        eq(deletionRequests.id, request.id),
        eq(deletionRequests.status, 'requested'),
      )).returning({
        id: deletionRequests.id,
        status: deletionRequests.status,
        cancelledAt: deletionRequests.cancelledAt,
      });
      if (!cancelled) throw new ConflictException('درخواست حذف هم‌زمان تغییر کرده است؛ وضعیت را دوباره بررسی کنید.');

      const [restoredAccount] = await tx.update(users)
        .set({ status: 'active', updatedAt: now })
        .where(and(eq(users.id, userId), eq(users.status, 'deletion_pending')))
        .returning({ id: users.id });
      if (!restoredAccount) throw new ConflictException('وضعیت حساب هم‌زمان تغییر کرده است؛ وضعیت را دوباره بررسی کنید.');
      await this.consumeMfaChallengesForUser(tx, userId, now);
      await tx.insert(auditLogs).values({
        actorUserId: userId,
        action: 'account.deletion_cancelled',
        entityType: 'user',
        entityId: userId,
        metadata: { requestId: cancelled.id, status: cancelled.status },
      });
      return cancelled;
    });
  }

  async cancelAccountDeletionByCredentials(input: AccountDeletionRecoveryDto): Promise<{ message: string }> {
    const genericMessage = 'اگر اطلاعات معتبر باشد و درخواست حذف فعالی وجود داشته باشد، لغو انجام می‌شود؛ سپس می‌توانید وارد شوید.';
    const email = normalizeEmail(input.email);
    const [user] = await this.db.select({ id: users.id })
      .from(users).where(eq(users.email, email)).limit(1);

    if (!user) {
      await argon2.verify(DUMMY_PASSWORD_HASH, input.password).catch(() => false);
      throw new UnauthorizedException(genericMessage);
    }

    try {
      await this.cancelAccountDeletion(user.id, input);
      return { message: genericMessage };
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof ConflictException) {
        throw new UnauthorizedException(genericMessage);
      }
      throw error;
    }
  }

  async verifySensitiveActionProof(
    tx: AuthTransaction,
    userId: string,
    proof: AccountDeletionProofDto,
    now = new Date(),
  ): Promise<void> {
    await this.verifyAccountDeletionProof(tx, userId, proof, now);
  }

  private async verifyAccountDeletionProof(
    tx: AuthTransaction,
    userId: string,
    proof: AccountDeletionProofDto,
    now: Date,
    allowDeletionPending = false,
  ): Promise<void> {
    const [account] = await tx.select({
      passwordHash: users.passwordHash,
      status: users.status,
    }).from(users).where(eq(users.id, userId)).for('no key update').limit(1);
    const validPassword = await argon2.verify(
      account?.passwordHash ?? DUMMY_PASSWORD_HASH,
      proof.password,
    ).catch(() => false);
    if (
      !account ||
      (account.status !== 'active' && !(allowDeletionPending && account.status === 'deletion_pending')) ||
      !validPassword
    ) {
      throw new UnauthorizedException('احراز هویت مجدد ناموفق بود.');
    }

    const [mfaState] = await tx.select({
      secretCiphertext: userMfa.secretCiphertext,
      enabledAt: userMfa.enabledAt,
      lastTotpCounter: userMfa.lastTotpCounter,
    }).from(userMfa).where(eq(userMfa.userId, userId)).for('update').limit(1);

    if (!mfaState?.enabledAt) {
      if (proof.code || proof.recoveryCode) {
        throw new UnauthorizedException('روش تأیید دومرحله‌ای برای این حساب فعال نیست.');
      }
      return;
    }

    if (proof.code && !proof.recoveryCode && mfaState.secretCiphertext) {
      const secret = decryptTotpSecret(mfaState.secretCiphertext, this.getMfaEncryptionKey());
      const counter = verifyTotpCode(secret, proof.code, now.getTime(), mfaState.lastTotpCounter);
      if (counter === null) throw new UnauthorizedException('کد تأیید دومرحله‌ای نامعتبر یا قبلاً استفاده شده است.');
      await tx.update(userMfa).set({
        lastTotpCounter: counter,
        updatedAt: now,
      }).where(and(
        eq(userMfa.userId, userId),
        lt(userMfa.lastTotpCounter, counter),
      ));
      return;
    }

    if (proof.recoveryCode && !proof.code) {
      const codeHash = hashRecoveryCode(proof.recoveryCode);
      if (!codeHash) throw new UnauthorizedException('کد بازیابی نامعتبر است.');
      const [consumed] = await tx.update(mfaRecoveryCodes).set({ usedAt: now })
        .where(and(
          eq(mfaRecoveryCodes.userId, userId),
          eq(mfaRecoveryCodes.codeHash, codeHash),
          isNull(mfaRecoveryCodes.usedAt),
        ))
        .returning({ id: mfaRecoveryCodes.id });
      if (!consumed) throw new UnauthorizedException('کد بازیابی نامعتبر یا قبلاً استفاده شده است.');
      return;
    }

    throw new UnauthorizedException('برای ادامه، کد یک‌بارمصرف یا یک کد بازیابی MFA لازم است.');
  }

  async login(input: LoginDto, metadata: AuthMetadata): Promise<LoginResult> {
    const email = normalizeEmail(input.email);
    const [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    const valid = await argon2.verify(user?.passwordHash ?? DUMMY_PASSWORD_HASH, input.password).catch(() => false);
    if (!user || !valid) throw new UnauthorizedException('ایمیل یا گذرواژه صحیح نیست.');
    if (user.status !== 'active' || !user.emailVerifiedAt) {
      throw new UnauthorizedException('ابتدا ایمیل خود را تأیید کنید.');
    }

    const privilegedMemberships = await this.db.select({ role: userRoles.role })
      .from(userRoles).where(and(
        eq(userRoles.userId, user.id),
        or(eq(userRoles.role, 'admin'), eq(userRoles.role, 'support')),
      ));
    const requiresMfa = privilegedMemberships.length > 0;
    const [mfaState] = await this.db.select({
      enabledAt: userMfa.enabledAt,
    }).from(userMfa).where(eq(userMfa.userId, user.id)).limit(1);

    if (requiresMfa && (this.isProductionMode() || mfaState?.enabledAt)) {
      return this.createMfaChallenge(
        user.id,
        user.role,
        mfaState?.enabledAt ? 'login' : 'setup',
        metadata,
      );
    }

    return this.createAuthenticatedLogin(user.id, user.role, metadata);
  }

  private async createMfaChallenge(
    userId: string,
    activeRole: AppRole,
    purpose: 'setup' | 'login',
    metadata: AuthMetadata,
  ): Promise<MfaChallengeResult> {
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const actualPurpose = await this.db.transaction(async (tx) => {
      const [account] = await tx.select({
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users).where(eq(users.id, userId)).for('update').limit(1);
      if (!account || account.status !== 'active' || !account.emailVerifiedAt) {
        throw new UnauthorizedException('حساب برای ورود فعال نیست.');
      }

      const roles = await tx.select({ role: userRoles.role })
        .from(userRoles).where(eq(userRoles.userId, userId));
      if (
        !roles.some((row) => PRIVILEGED_ROLES.includes(row.role)) ||
        !roles.some((row) => row.role === activeRole)
      ) {
        throw new UnauthorizedException('نقش مدیریتی این حساب معتبر نیست.');
      }

      const [mfaState] = await tx.select({ enabledAt: userMfa.enabledAt })
        .from(userMfa).where(eq(userMfa.userId, userId)).limit(1);
      const nextPurpose: 'setup' | 'login' = mfaState?.enabledAt ? 'login' : 'setup';

      await tx.update(mfaLoginChallenges).set({ consumedAt: now }).where(and(
        eq(mfaLoginChallenges.userId, userId),
        isNull(mfaLoginChallenges.consumedAt),
      ));
      await tx.delete(mfaLoginChallenges).where(and(
        eq(mfaLoginChallenges.userId, userId),
        lt(mfaLoginChallenges.expiresAt, now),
      ));
      await tx.insert(mfaLoginChallenges).values({
        userId,
        activeRole,
        purpose: nextPurpose,
        tokenHash: sha256(token),
        expiresAt: new Date(now.getTime() + MFA_CHALLENGE_TTL_MS),
        userAgent: metadata.userAgent?.slice(0, 1000),
        ipAddress: metadata.ipAddress?.slice(0, 64),
      });
      return nextPurpose;
    });
    return {
      mfaRequired: true,
      mfaSetupRequired: actualPurpose === 'setup',
      challengeToken: token,
      expiresInSeconds: MFA_CHALLENGE_TTL_MS / 1000,
    };
  }

  private async lockMfaChallenge(
    tx: AuthTransaction,
    tokenHash: string,
  ): Promise<typeof mfaLoginChallenges.$inferSelect | undefined> {
    const [candidate] = await tx.select({
      userId: mfaLoginChallenges.userId,
    }).from(mfaLoginChallenges)
      .where(eq(mfaLoginChallenges.tokenHash, tokenHash))
      .limit(1);
    if (!candidate) return undefined;

    const [account] = await tx.select({ id: users.id })
      .from(users).where(eq(users.id, candidate.userId)).for('update').limit(1);
    if (!account) return undefined;

    const [challenge] = await tx.select().from(mfaLoginChallenges)
      .where(eq(mfaLoginChallenges.tokenHash, tokenHash))
      .for('update')
      .limit(1);
    if (!challenge || challenge.userId !== candidate.userId) return undefined;
    return challenge;
  }

  private async createAuthenticatedLogin(
    userId: string,
    activeRole: AppRole,
    metadata: AuthMetadata,
    mfaVerifiedAt?: Date,
  ): Promise<AuthenticatedLoginResult> {
    const created = await this.db.transaction((tx) => this.insertLoginSession(
      tx,
      userId,
      activeRole,
      metadata,
      mfaVerifiedAt,
    ));
    return {
      accessToken: await this.issueAccessToken(userId, activeRole, created.sessionId),
      refreshToken: created.refreshToken,
      user: await this.getUser(userId, activeRole),
    };
  }

  getRefreshTokenTtlMs(): number {
    const days = Number(this.config.get('REFRESH_TOKEN_TTL_DAYS', 30));
    if (!Number.isSafeInteger(days) || days < 1 || days > 365) {
      throw new Error('REFRESH_TOKEN_TTL_DAYS must be an integer between 1 and 365.');
    }
    return days * 24 * 60 * 60 * 1000;
  }

  private async insertLoginSession(
    tx: AuthTransaction,
    userId: string,
    activeRole: AppRole,
    metadata: AuthMetadata,
    mfaVerifiedAt?: Date,
  ): Promise<{ sessionId: string; refreshToken: string }> {
    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = new Date(Date.now() + this.getRefreshTokenTtlMs());
    const [session] = await tx.insert(refreshSessions).values({
      userId,
      activeRole,
      tokenHash: sha256(refreshToken),
      expiresAt,
      mfaVerifiedAt,
      userAgent: metadata.userAgent?.slice(0, 1000),
      ipAddress: metadata.ipAddress?.slice(0, 64),
    }).returning({ id: refreshSessions.id });
    await tx.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, userId));
    return { sessionId: session.id, refreshToken };
  }

  async beginMfaSetup(challengeToken: string): Promise<{ secret: string; otpauthUri: string; expiresInSeconds: number }> {
    const now = new Date();
    const key = this.getMfaEncryptionKey();
    const enrollment = await this.db.transaction(async (tx) => {
      const challenge = await this.lockMfaChallenge(tx, sha256(challengeToken));
      if (!this.isUsableMfaChallenge(challenge, now) || challenge.purpose !== 'setup') {
        throw new UnauthorizedException('فرصت راه‌اندازی MFA معتبر نیست؛ دوباره وارد شوید.');
      }

      const [account] = await tx.select({
        email: users.email,
        status: users.status,
        emailVerifiedAt: users.emailVerifiedAt,
      }).from(users).where(eq(users.id, challenge.userId)).for('update').limit(1);
      if (!account || account.status !== 'active' || !account.emailVerifiedAt) {
        throw new UnauthorizedException('حساب برای راه‌اندازی MFA فعال نیست.');
      }

      const roles = await tx.select({ role: userRoles.role }).from(userRoles)
        .where(eq(userRoles.userId, challenge.userId));
      if (
        !roles.some((row) => PRIVILEGED_ROLES.includes(row.role)) ||
        !roles.some((row) => row.role === challenge.activeRole)
      ) {
        throw new UnauthorizedException('نقش مدیریتی این حساب معتبر نیست.');
      }

      const [existing] = await tx.select().from(userMfa)
        .where(eq(userMfa.userId, challenge.userId))
        .for('update')
        .limit(1);
      if (existing?.enabledAt) {
        throw new ConflictException('MFA این حساب قبلاً فعال شده است؛ دوباره وارد شوید.');
      }
      const secret = existing?.pendingSecretCiphertext
        ? decryptTotpSecret(existing.pendingSecretCiphertext, key)
        : generateTotpSecret();

      if (existing) {
        if (!existing.pendingSecretCiphertext) {
          await tx.update(userMfa).set({
            pendingSecretCiphertext: encryptTotpSecret(secret, key),
            updatedAt: now,
          }).where(eq(userMfa.userId, challenge.userId));
        }
      } else {
        await tx.insert(userMfa).values({
          userId: challenge.userId,
          pendingSecretCiphertext: encryptTotpSecret(secret, key),
        });
      }

      return { secret, email: account.email };
    });

    const label = encodeURIComponent(`Karban:${enrollment.email}`);
    const issuer = encodeURIComponent('Karban');
    const otpauthUri =
      `otpauth://totp/${label}?secret=${enrollment.secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;

    return {
      secret: enrollment.secret,
      otpauthUri,
      expiresInSeconds: MFA_CHALLENGE_TTL_MS / 1000,
    };
  }

  async completeMfaSetup(
    challengeToken: string,
    code: string,
    metadata: AuthMetadata,
  ): Promise<MfaCompletionResult> {
    const now = new Date();
    const recoveryCodes = generateRecoveryCodes(MFA_RECOVERY_CODE_COUNT);
    const key = this.getMfaEncryptionKey();
    const outcome = await this.db.transaction(async (tx) => {
      const challenge = await this.lockMfaChallenge(tx, sha256(challengeToken));
      if (!this.isUsableMfaChallenge(challenge, now) || challenge.purpose !== 'setup') {
        return { valid: false as const };
      }

      if (!await this.isEligiblePrivilegedAccount(tx, challenge.userId, challenge.activeRole)) {
        await this.consumeMfaChallengesForUser(tx, challenge.userId, now);
        return { valid: false as const };
      }

      const [state] = await tx.select().from(userMfa)
        .where(eq(userMfa.userId, challenge.userId))
        .for('update')
        .limit(1);
      if (!state?.pendingSecretCiphertext || state.enabledAt) {
        await this.consumeMfaChallengesForUser(tx, challenge.userId, now);
        return { valid: false as const };
      }

      const secret = decryptTotpSecret(state.pendingSecretCiphertext, key);
      const counter = verifyTotpCode(secret, code, now.getTime(), state.lastTotpCounter);
      if (counter === null) {
        await this.recordMfaFailure(tx, challenge, now);
        return { valid: false as const };
      }

      const encryptedSecret = state.pendingSecretCiphertext;
      await tx.update(userMfa).set({
        secretCiphertext: encryptedSecret,
        pendingSecretCiphertext: null,
        enabledAt: now,
        lastTotpCounter: counter,
        updatedAt: now,
      }).where(eq(userMfa.userId, challenge.userId));

      await tx.insert(mfaRecoveryCodes).values(recoveryCodes.map((recoveryCode) => ({
        userId: challenge.userId,
        codeHash: hashRecoveryCode(recoveryCode)!,
      })));
      await this.consumeMfaChallengesForUser(tx, challenge.userId, now);
      const session = await this.insertLoginSession(
        tx,
        challenge.userId,
        challenge.activeRole,
        metadata,
        now,
      );
      await tx.insert(auditLogs).values({
        actorUserId: challenge.userId,
        action: 'auth.mfa_enabled',
        entityType: 'user',
        entityId: challenge.userId,
        metadata: { method: 'totp', recoveryCodesIssued: recoveryCodes.length },
        ipAddress: metadata.ipAddress?.slice(0, 64),
      });

      return { valid: true as const, ...session, userId: challenge.userId, activeRole: challenge.activeRole };
    });

    if (!outcome.valid) throw new UnauthorizedException('کد تأیید MFA معتبر نیست یا فرصت راه‌اندازی پایان یافته است.');
    return {
      accessToken: await this.issueAccessToken(outcome.userId, outcome.activeRole, outcome.sessionId),
      refreshToken: outcome.refreshToken,
      user: await this.getUser(outcome.userId, outcome.activeRole),
      recoveryCodes,
    };
  }

  async verifyMfaLogin(
    challengeToken: string,
    code: string | undefined,
    recoveryCode: string | undefined,
    metadata: AuthMetadata,
  ): Promise<MfaCompletionResult> {
    if (Boolean(code) === Boolean(recoveryCode)) {
      throw new BadRequestException('یک کد TOTP یا یک recovery code ارسال کنید.');
    }
    const now = new Date();
    const outcome = await this.db.transaction(async (tx) => {
      const challenge = await this.lockMfaChallenge(tx, sha256(challengeToken));
      if (!this.isUsableMfaChallenge(challenge, now) || challenge.purpose !== 'login') {
        return { valid: false as const };
      }
      if (!await this.isEligiblePrivilegedAccount(tx, challenge.userId, challenge.activeRole)) {
        await this.consumeMfaChallengesForUser(tx, challenge.userId, now);
        return { valid: false as const };
      }

      const [state] = await tx.select().from(userMfa)
        .where(eq(userMfa.userId, challenge.userId))
        .for('update')
        .limit(1);
      if (!state?.secretCiphertext || !state.enabledAt) {
        await this.consumeMfaChallengesForUser(tx, challenge.userId, now);
        return { valid: false as const };
      }

      let method: 'totp' | 'recovery';
      if (code) {
        const secret = decryptTotpSecret(state.secretCiphertext, this.getMfaEncryptionKey());
        const counter = verifyTotpCode(secret, code, now.getTime(), state.lastTotpCounter);
        if (counter === null) {
          await this.recordMfaFailure(tx, challenge, now);
          return { valid: false as const };
        }
        const [updatedMfa] = await tx.update(userMfa).set({
          lastTotpCounter: counter,
          updatedAt: now,
        }).where(and(
          eq(userMfa.userId, challenge.userId),
          lt(userMfa.lastTotpCounter, counter),
        )).returning({ userId: userMfa.userId });
        if (!updatedMfa) {
          await this.recordMfaFailure(tx, challenge, now);
          return { valid: false as const };
        }
        method = 'totp';
      } else {
        const recoveryHash = hashRecoveryCode(recoveryCode ?? '');
        if (!recoveryHash) {
          await this.recordMfaFailure(tx, challenge, now);
          return { valid: false as const };
        }
        const [storedCode] = await tx.select({ id: mfaRecoveryCodes.id })
          .from(mfaRecoveryCodes).where(and(
            eq(mfaRecoveryCodes.userId, challenge.userId),
            eq(mfaRecoveryCodes.codeHash, recoveryHash),
            isNull(mfaRecoveryCodes.usedAt),
          )).for('update').limit(1);
        if (!storedCode) {
          await this.recordMfaFailure(tx, challenge, now);
          return { valid: false as const };
        }
        const [consumedCode] = await tx.update(mfaRecoveryCodes).set({ usedAt: now })
          .where(and(
            eq(mfaRecoveryCodes.id, storedCode.id),
            isNull(mfaRecoveryCodes.usedAt),
          )).returning({ id: mfaRecoveryCodes.id });
        if (!consumedCode) {
          await this.recordMfaFailure(tx, challenge, now);
          return { valid: false as const };
        }
        method = 'recovery';
      }

      await this.consumeMfaChallengesForUser(tx, challenge.userId, now);
      const session = await this.insertLoginSession(
        tx,
        challenge.userId,
        challenge.activeRole,
        metadata,
        now,
      );
      await tx.insert(auditLogs).values({
        actorUserId: challenge.userId,
        action: 'auth.mfa_login',
        entityType: 'user',
        entityId: challenge.userId,
        metadata: { method },
        ipAddress: metadata.ipAddress?.slice(0, 64),
      });
      return { valid: true as const, ...session, userId: challenge.userId, activeRole: challenge.activeRole };
    });

    if (!outcome.valid) throw new UnauthorizedException('کد MFA نامعتبر است یا فرصت ورود پایان یافته است.');
    return {
      accessToken: await this.issueAccessToken(outcome.userId, outcome.activeRole, outcome.sessionId),
      refreshToken: outcome.refreshToken,
      user: await this.getUser(outcome.userId, outcome.activeRole),
    };
  }

  private isUsableMfaChallenge(
    challenge: typeof mfaLoginChallenges.$inferSelect | undefined,
    now: Date,
  ): challenge is typeof mfaLoginChallenges.$inferSelect {
    return Boolean(
      challenge &&
      !challenge.consumedAt &&
      challenge.expiresAt > now &&
      challenge.attempts < MFA_MAX_ATTEMPTS,
    );
  }

  private async isEligiblePrivilegedAccount(
    tx: AuthTransaction,
    userId: string,
    activeRole: AppRole,
  ): Promise<boolean> {
    const [account] = await tx.select({
      status: users.status,
      emailVerifiedAt: users.emailVerifiedAt,
    }).from(users).where(eq(users.id, userId)).for('update').limit(1);
    if (!account || account.status !== 'active' || !account.emailVerifiedAt) return false;

    const roles = await tx.select({ role: userRoles.role })
      .from(userRoles).where(eq(userRoles.userId, userId));
    return roles.some((row) => PRIVILEGED_ROLES.includes(row.role)) &&
      roles.some((row) => row.role === activeRole);
  }

  private async consumeMfaChallengesForUser(
    tx: AuthTransaction,
    userId: string,
    now: Date,
  ): Promise<void> {
    await tx.update(mfaLoginChallenges).set({ consumedAt: now })
      .where(and(
        eq(mfaLoginChallenges.userId, userId),
        isNull(mfaLoginChallenges.consumedAt),
      ));
  }

  private async recordMfaFailure(
    tx: AuthTransaction,
    challenge: typeof mfaLoginChallenges.$inferSelect,
    now: Date,
  ): Promise<void> {
    const nextAttempts = challenge.attempts + 1;
    await tx.update(mfaLoginChallenges).set({
      attempts: nextAttempts,
      consumedAt: nextAttempts >= MFA_MAX_ATTEMPTS ? now : null,
    }).where(and(
      eq(mfaLoginChallenges.id, challenge.id),
      isNull(mfaLoginChallenges.consumedAt),
    ));
  }

  private getMfaEncryptionKey(): Buffer {
    return parseMfaEncryptionKey(this.config.get<string>('MFA_ENCRYPTION_KEY'));
  }

  async refresh(rawToken: string, metadata: { userAgent?: string; ipAddress?: string }) {
    const [session] = await this.db.select().from(refreshSessions)
      .where(eq(refreshSessions.tokenHash, sha256(rawToken))).limit(1);
    if (!session) throw new UnauthorizedException('نشست معتبر نیست.');

    if (session.revokedAt) {
      if (session.replacedBySessionId) {
        await this.db.update(refreshSessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(refreshSessions.userId, session.userId), isNull(refreshSessions.revokedAt)));
      }
      throw new UnauthorizedException('نشست قبلی دوباره استفاده شده است؛ دوباره وارد شوید.');
    }
    if (session.expiresAt <= new Date()) {
      await this.db.update(refreshSessions).set({ revokedAt: new Date() })
        .where(eq(refreshSessions.id, session.id));
      throw new UnauthorizedException('نشست منقضی شده است.');
    }

    const [user] = await this.db.select({ id: users.id, status: users.status })
      .from(users).where(eq(users.id, session.userId)).limit(1);
    const roleRows = await this.db.select({ role: userRoles.role }).from(userRoles)
      .where(eq(userRoles.userId, session.userId));
    const roleMembership = roleRows.some((row) => row.role === session.activeRole);
    const isPrivileged = roleRows.some((row) => PRIVILEGED_ROLES.includes(row.role));
    if (!user || (user.status !== 'active' && user.status !== 'suspended' && user.status !== 'deletion_pending') || !roleMembership) {
      await this.db.update(refreshSessions).set({ revokedAt: new Date() })
        .where(eq(refreshSessions.id, session.id));
      throw new UnauthorizedException();
    }

    if (this.isProductionMode() && isPrivileged) {
      const [mfaState] = await this.db.select({ enabledAt: userMfa.enabledAt })
        .from(userMfa).where(eq(userMfa.userId, session.userId)).limit(1);
      if (!mfaState?.enabledAt || !session.mfaVerifiedAt) {
        await this.db.update(refreshSessions).set({ revokedAt: new Date() })
          .where(and(eq(refreshSessions.id, session.id), isNull(refreshSessions.revokedAt)));
        throw new UnauthorizedException('برای ادامهٔ نشست حساب مدیریتی، احراز هویت دومرحله‌ای الزامی است.');
      }
    }

    const nextToken = randomBytes(48).toString('base64url');
    const nextExpiry = new Date(Date.now() + this.getRefreshTokenTtlMs());
    let rotated = false;
    let nextSessionId: string | undefined;
    await this.db.transaction(async (tx) => {
      const [updated] = await tx.update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(and(
          eq(refreshSessions.id, session.id),
          eq(refreshSessions.activeRole, session.activeRole),
          isNull(refreshSessions.revokedAt),
          gt(refreshSessions.expiresAt, new Date()),
        ))
        .returning({ id: refreshSessions.id });
      if (!updated) return;
      const [next] = await tx.insert(refreshSessions).values({
        userId: session.userId,
        activeRole: session.activeRole,
        tokenHash: sha256(nextToken),
        expiresAt: nextExpiry,
        mfaVerifiedAt: session.mfaVerifiedAt,
        userAgent: metadata.userAgent?.slice(0, 1000),
        ipAddress: metadata.ipAddress?.slice(0, 64),
      }).returning({ id: refreshSessions.id });
      nextSessionId = next.id;
      await tx.update(refreshSessions)
        .set({ replacedBySessionId: next.id })
        .where(eq(refreshSessions.id, session.id));
      rotated = true;
    });
    if (!rotated || !nextSessionId) {
      // A concurrent refresh or role switch may have won the compare-and-swap.
      // Revoke the session family only when a later request observes an already
      // rotated token (handled by the revokedAt + replacedBySessionId branch above).
      throw new UnauthorizedException('نشست هم‌زمان تغییر کرده است؛ دوباره تلاش کنید.');
    }

    return { accessToken: await this.issueAccessToken(user.id, session.activeRole, nextSessionId), refreshToken: nextToken };
  }

  async logout(rawToken?: string): Promise<void> {
    if (!rawToken) return;
    await this.db.update(refreshSessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshSessions.tokenHash, sha256(rawToken)), isNull(refreshSessions.revokedAt)));
  }

  async getUser(userId: string, activeRole?: AppRole, allowSuspended = false, allowDeletionPending = false) {
    const [user] = await this.db.select({
      id: users.id,
      email: users.email,
      phone: users.phone,
      role: users.role,
      status: users.status,
      emailVerifiedAt: users.emailVerifiedAt,
    }).from(users).where(eq(users.id, userId)).limit(1);
    if (
      !user ||
      (user.status !== 'active' &&
        !(allowSuspended && user.status === 'suspended') &&
        !(allowDeletionPending && user.status === 'deletion_pending'))
    ) throw new UnauthorizedException();

    const roleRows = await this.db.select({ role: userRoles.role }).from(userRoles)
      .where(eq(userRoles.userId, userId));
    const roles = roleRows.map((row) => row.role);
    const selectedRole = activeRole ?? user.role;
    if (!roles.includes(selectedRole)) throw new UnauthorizedException('نقش فعال این نشست معتبر نیست.');
    return { ...user, role: selectedRole, roles };
  }

  async assertAccessSession(userId: string, sessionId: string, activeRole: AppRole): Promise<void> {
    const [session] = await this.db.select({
      activeRole: refreshSessions.activeRole,
      expiresAt: refreshSessions.expiresAt,
      revokedAt: refreshSessions.revokedAt,
      mfaVerifiedAt: refreshSessions.mfaVerifiedAt,
    }).from(refreshSessions).where(and(
      eq(refreshSessions.id, sessionId),
      eq(refreshSessions.userId, userId),
    )).limit(1);
    if (!session || session.revokedAt || session.expiresAt <= new Date() || session.activeRole !== activeRole) {
      throw new UnauthorizedException('نشست معتبر نیست یا نقش فعال آن تغییر کرده است.');
    }

    if (this.isProductionMode()) {
      const privilegedMemberships = await this.db.select({ role: userRoles.role })
        .from(userRoles).where(and(
          eq(userRoles.userId, userId),
          or(eq(userRoles.role, 'admin'), eq(userRoles.role, 'support')),
        ));
      if (privilegedMemberships.length > 0) {
        const [mfaState] = await this.db.select({ enabledAt: userMfa.enabledAt })
          .from(userMfa).where(eq(userMfa.userId, userId)).limit(1);
        if (!mfaState?.enabledAt || !session.mfaVerifiedAt) {
          throw new UnauthorizedException('برای حساب مدیریتی، احراز هویت دومرحله‌ای لازم است.');
        }
      }
    }
  }

  async activateRole(userId: string, sessionId: string, role: 'candidate' | 'employer', fullName?: string) {
    if (role !== 'candidate' && role !== 'employer') {
      throw new ForbiddenException('این نقش از مسیر فعال‌سازی عمومی قابل دریافت نیست.');
    }

    await this.db.transaction(async (tx) => {
      const [session] = await tx.select({
        activeRole: refreshSessions.activeRole,
        expiresAt: refreshSessions.expiresAt,
        revokedAt: refreshSessions.revokedAt,
      }).from(refreshSessions).where(and(
        eq(refreshSessions.id, sessionId),
        eq(refreshSessions.userId, userId),
      )).limit(1);
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw new UnauthorizedException('نشست معتبر نیست. دوباره وارد شوید.');
      }

      const [membership] = await tx.insert(userRoles).values({
        userId,
        role,
        grantedByUserId: userId,
      }).onConflictDoNothing().returning({ role: userRoles.role });

      if (role === 'candidate') {
        const [profile] = await tx.select({ userId: candidateProfiles.userId }).from(candidateProfiles)
          .where(eq(candidateProfiles.userId, userId)).limit(1);
        if (!profile) {
          if (!fullName?.trim()) throw new BadRequestException('برای فعال‌سازی پنل کارجو، نام و نام خانوادگی لازم است.');
          await tx.insert(candidateProfiles).values({ userId, fullName: fullName.trim(), isPublic: false });
        }
      }

      const [updatedSession] = await tx.update(refreshSessions).set({ activeRole: role })
        .where(and(
          eq(refreshSessions.id, sessionId),
          eq(refreshSessions.userId, userId),
          eq(refreshSessions.activeRole, session.activeRole),
          isNull(refreshSessions.revokedAt),
          gt(refreshSessions.expiresAt, new Date()),
        )).returning({ id: refreshSessions.id });
      if (!updatedSession) throw new UnauthorizedException('نشست در حین تغییر نقش منقضی یا باطل شد.');

      await tx.insert(auditLogs).values({
        actorUserId: userId,
        action: membership ? 'user.role_activated' : 'auth.active_role_changed',
        entityType: 'user',
        entityId: userId,
        metadata: { role, membershipAdded: Boolean(membership), previousActiveRole: session.activeRole },
      });
    });

    return {
      accessToken: await this.issueAccessToken(userId, role, sessionId),
      user: await this.getUser(userId, role),
    };
  }

  private isDevelopmentMode(): boolean {
    const environment = this.config.get<string>('NODE_ENV');
    return environment === 'development' || environment === 'test';
  }

  private isProductionMode(): boolean {
    return this.config.get<string>('NODE_ENV') === 'production';
  }

  private issueAccessToken(userId: string, role: AppRole, sessionId: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId, role, sid: sessionId }, { expiresIn: this.config.get('JWT_ACCESS_TTL', '15m') as JwtSignOptions['expiresIn'] });
  }
}
