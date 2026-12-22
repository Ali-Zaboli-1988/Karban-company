import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService, type JwtSignOptions } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Inject } from '@nestjs/common';
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { users, candidateProfiles, refreshSessions, emailVerificationTokens, passwordResetTokens, userRoles, auditLogs } from '../database/schema.js';
import type { RegisterDto } from './dto/register.dto.js';
import type { LoginDto } from './dto/login.dto.js';
import type { ResendVerificationDto } from './dto/resend-verification.dto.js';
import { EmailService } from '../email/email.service.js';
import type { AppRole } from './roles.decorator.js';

export const REFRESH_COOKIE = 'karban_refresh';
const VERIFY_HOURS = 24;
const RESET_MINUTES = 30;
const RESET_REQUEST_COOLDOWN_MS = 60_000;
const GENERIC_RESET_MESSAGE = 'اگر حساب فعالی با این ایمیل وجود داشته باشد، راهنمای بازیابی ارسال خواهد شد.';
const DUMMY_PASSWORD_HASH = '$argon2id$v=19$m=65536,t=3,p=1$qT/AiR3YrRYJzHPhWI9CGQ$ABgQQh1Id1Lcy/uOusBeof6lzzkmKgh+aPvELabZl6Y';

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
    const [user] = await this.db.select({
      id: users.id,
      status: users.status,
      emailVerifiedAt: users.emailVerifiedAt,
    }).from(users).where(eq(users.email, email)).limit(1);

    if (!user || user.status !== 'pending' || user.emailVerifiedAt) {
      return { message: 'اگر حساب نیازمند تأیید باشد، پیوند جدید ارسال خواهد شد.' };
    }

    const rawToken = randomBytes(32).toString('base64url');
    await this.db.transaction(async (tx) => {
      await tx.update(emailVerificationTokens)
        .set({ consumedAt: new Date() })
        .where(and(eq(emailVerificationTokens.userId, user.id), isNull(emailVerificationTokens.consumedAt)));
      await tx.insert(emailVerificationTokens).values({
        userId: user.id,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + VERIFY_HOURS * 60 * 60 * 1000),
      });
    });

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
      const [consumed] = await tx.update(emailVerificationTokens)
        .set({ consumedAt: new Date() })
        .where(and(eq(emailVerificationTokens.id, record.id), isNull(emailVerificationTokens.consumedAt)))
        .returning({ id: emailVerificationTokens.id });
      if (!consumed) throw new UnauthorizedException('این پیوند قبلاً استفاده شده است.');
      await tx.update(users)
        .set({ status: 'active', emailVerifiedAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, record.userId));
    });
    return { message: 'ایمیل با موفقیت تأیید شد. اکنون می‌توانید وارد شوید.' };
  }

  async requestPasswordReset(input: { email: string }): Promise<{ message: string; devResetToken?: string }> {
    const email = normalizeEmail(input.email);
    const [user] = await this.db.select({
      id: users.id,
      status: users.status,
      emailVerifiedAt: users.emailVerifiedAt,
    }).from(users).where(eq(users.email, email)).limit(1);

    if (!user || user.status !== 'active' || !user.emailVerifiedAt) {
      return { message: GENERIC_RESET_MESSAGE };
    }

    const cooldownSince = new Date(Date.now() - RESET_REQUEST_COOLDOWN_MS);
    const [recentRequest] = await this.db.select({ id: passwordResetTokens.id })
      .from(passwordResetTokens)
      .where(and(eq(passwordResetTokens.userId, user.id), gt(passwordResetTokens.createdAt, cooldownSince)))
      .limit(1);
    if (recentRequest) return { message: GENERIC_RESET_MESSAGE };

    const rawToken = randomBytes(32).toString('base64url');
    await this.db.transaction(async (tx) => {
      await tx.update(passwordResetTokens)
        .set({ consumedAt: new Date() })
        .where(and(eq(passwordResetTokens.userId, user.id), isNull(passwordResetTokens.consumedAt)));
      await tx.insert(passwordResetTokens).values({
        userId: user.id,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + RESET_MINUTES * 60 * 1000),
      });
    });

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
      const [consumed] = await tx.update(passwordResetTokens)
        .set({ consumedAt: now })
        .where(and(
          eq(passwordResetTokens.id, record.id),
          isNull(passwordResetTokens.consumedAt),
          gt(passwordResetTokens.expiresAt, now),
        )).returning({ id: passwordResetTokens.id });
      if (!consumed) throw new UnauthorizedException('پیوند بازیابی قبلاً استفاده شده یا منقضی شده است.');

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

  async login(input: LoginDto, metadata: { userAgent?: string; ipAddress?: string }) {
    const email = normalizeEmail(input.email);
    const [user] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    const valid = await argon2.verify(user?.passwordHash ?? DUMMY_PASSWORD_HASH, input.password).catch(() => false);
    if (!user || !valid) throw new UnauthorizedException('ایمیل یا گذرواژه صحیح نیست.');
    if (user.status !== 'active' || !user.emailVerifiedAt) {
      throw new UnauthorizedException('ابتدا ایمیل خود را تأیید کنید.');
    }

    const refreshToken = randomBytes(48).toString('base64url');
    const expiresAt = new Date(Date.now() + Number(this.config.get('REFRESH_TOKEN_TTL_DAYS', 30)) * 24 * 60 * 60 * 1000);
    const [session] = await this.db.insert(refreshSessions).values({
      userId: user.id,
      activeRole: user.role,
      tokenHash: sha256(refreshToken),
      expiresAt,
      userAgent: metadata.userAgent?.slice(0, 1000),
      ipAddress: metadata.ipAddress?.slice(0, 64),
    }).returning({ id: refreshSessions.id });
    await this.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));

    return {
      accessToken: await this.issueAccessToken(user.id, user.role, session.id),
      refreshToken,
      user: await this.getUser(user.id, user.role),
    };
  }

  async refresh(rawToken: string, metadata: { userAgent?: string; ipAddress?: string }) {
    const [session] = await this.db.select().from(refreshSessions)
      .where(eq(refreshSessions.tokenHash, sha256(rawToken))).limit(1);
    if (!session) throw new UnauthorizedException('نشست معتبر نیست.');

    if (session.revokedAt) {
      await this.db.update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshSessions.userId, session.userId), isNull(refreshSessions.revokedAt)));
      throw new UnauthorizedException('نشست قبلی دوباره استفاده شده است؛ دوباره وارد شوید.');
    }
    if (session.expiresAt <= new Date()) {
      await this.db.update(refreshSessions).set({ revokedAt: new Date() })
        .where(eq(refreshSessions.id, session.id));
      throw new UnauthorizedException('نشست منقضی شده است.');
    }

    const [user] = await this.db.select({ id: users.id, status: users.status })
      .from(users).where(eq(users.id, session.userId)).limit(1);
    const [roleMembership] = await this.db.select({ role: userRoles.role }).from(userRoles)
      .where(and(eq(userRoles.userId, session.userId), eq(userRoles.role, session.activeRole))).limit(1);
    if (!user || user.status !== 'active' || !roleMembership) {
      await this.db.update(refreshSessions).set({ revokedAt: new Date() })
        .where(eq(refreshSessions.id, session.id));
      throw new UnauthorizedException();
    }

    const nextToken = randomBytes(48).toString('base64url');
    const nextExpiry = new Date(Date.now() + Number(this.config.get('REFRESH_TOKEN_TTL_DAYS', 30)) * 24 * 60 * 60 * 1000);
    let rotated = false;
    let nextSessionId: string | undefined;
    await this.db.transaction(async (tx) => {
      const [updated] = await tx.update(refreshSessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshSessions.id, session.id), isNull(refreshSessions.revokedAt)))
        .returning({ id: refreshSessions.id });
      if (!updated) return;
      const [next] = await tx.insert(refreshSessions).values({
        userId: session.userId,
        activeRole: session.activeRole,
        tokenHash: sha256(nextToken),
        expiresAt: nextExpiry,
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
      await this.db.update(refreshSessions).set({ revokedAt: new Date() })
        .where(and(eq(refreshSessions.userId, session.userId), isNull(refreshSessions.revokedAt)));
      throw new UnauthorizedException('نشست قبلاً استفاده شده است.');
    }

    return { accessToken: await this.issueAccessToken(user.id, session.activeRole, nextSessionId), refreshToken: nextToken };
  }

  async logout(rawToken?: string): Promise<void> {
    if (!rawToken) return;
    await this.db.update(refreshSessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshSessions.tokenHash, sha256(rawToken)), isNull(refreshSessions.revokedAt)));
  }

  async getUser(userId: string, activeRole?: AppRole) {
    const [user] = await this.db.select({
      id: users.id,
      email: users.email,
      phone: users.phone,
      role: users.role,
      status: users.status,
      emailVerifiedAt: users.emailVerifiedAt,
    }).from(users).where(eq(users.id, userId)).limit(1);
    if (!user || user.status !== 'active') throw new UnauthorizedException();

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
    }).from(refreshSessions).where(and(
      eq(refreshSessions.id, sessionId),
      eq(refreshSessions.userId, userId),
    )).limit(1);
    if (!session || session.revokedAt || session.expiresAt <= new Date() || session.activeRole !== activeRole) {
      throw new UnauthorizedException('نشست معتبر نیست یا نقش فعال آن تغییر کرده است.');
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

  private issueAccessToken(userId: string, role: AppRole, sessionId: string): Promise<string> {
    return this.jwt.signAsync({ sub: userId, role, sid: sessionId }, { expiresIn: this.config.get('JWT_ACCESS_TTL', '15m') as JwtSignOptions['expiresIn'] });
  }
}
