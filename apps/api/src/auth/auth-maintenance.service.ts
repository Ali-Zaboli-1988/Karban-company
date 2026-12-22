import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { asc, inArray, lt } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import {
  emailVerificationTokens,
  mfaLoginChallenges,
  passwordResetTokens,
  refreshSessions,
} from '../database/schema.js';

const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const MAX_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_BATCH_SIZE = 500;
const MAX_BATCH_SIZE = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type AuthMaintenanceResult = {
  refreshSessions: number;
  emailVerificationTokens: number;
  passwordResetTokens: number;
  mfaLoginChallenges: number;
};

@Injectable()
export class AuthMaintenanceService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AuthMaintenanceService.name);
  private readonly enabled: boolean;
  private readonly intervalMs: number;
  private readonly retentionDays: number;
  private readonly batchSize: number;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private stopping = false;

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    config: ConfigService,
  ) {
    const production = config.get<string>('NODE_ENV') === 'production';
    const enabledSetting = config.get<string>('AUTH_TOKEN_CLEANUP_ENABLED')?.trim();
    this.enabled = enabledSetting ? enabledSetting === 'true' : production;
    const interval = Number(config.get<string>('AUTH_TOKEN_CLEANUP_INTERVAL_MS', String(DEFAULT_INTERVAL_MS)));
    this.intervalMs = Number.isInteger(interval) && interval >= MIN_INTERVAL_MS && interval <= MAX_INTERVAL_MS
      ? interval : DEFAULT_INTERVAL_MS;
    const retention = Number(config.get<string>('AUTH_TOKEN_RETENTION_DAYS', String(DEFAULT_RETENTION_DAYS)));
    this.retentionDays = Number.isInteger(retention) && retention >= 7 && retention <= 365
      ? retention : DEFAULT_RETENTION_DAYS;
    const batchSize = Number(config.get<string>('AUTH_TOKEN_CLEANUP_BATCH_SIZE', String(DEFAULT_BATCH_SIZE)));
    this.batchSize = Number.isInteger(batchSize) && batchSize >= 1 && batchSize <= MAX_BATCH_SIZE
      ? batchSize : DEFAULT_BATCH_SIZE;
  }

  onApplicationBootstrap(): void {
    if (this.enabled) this.scheduleNextRun();
  }

  onApplicationShutdown(): void {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<AuthMaintenanceResult> {
    const empty: AuthMaintenanceResult = {
      refreshSessions: 0,
      emailVerificationTokens: 0,
      passwordResetTokens: 0,
      mfaLoginChallenges: 0,
    };
    if (this.running) return empty;
    this.running = true;
    try {
      const cutoff = new Date(Date.now() - this.retentionDays * DAY_MS);
      return await this.db.transaction(async (tx) => {
        const result: AuthMaintenanceResult = { ...empty };

        const sessions = await tx.select({ id: refreshSessions.id }).from(refreshSessions)
          .where(lt(refreshSessions.expiresAt, cutoff))
          .orderBy(asc(refreshSessions.expiresAt))
          .for('update', { skipLocked: true })
          .limit(this.batchSize);
        if (sessions.length) {
          await tx.delete(refreshSessions).where(inArray(refreshSessions.id, sessions.map((row) => row.id)));
          result.refreshSessions = sessions.length;
        }

        const verificationTokens = await tx.select({ id: emailVerificationTokens.id }).from(emailVerificationTokens)
          .where(lt(emailVerificationTokens.expiresAt, cutoff))
          .orderBy(asc(emailVerificationTokens.expiresAt))
          .for('update', { skipLocked: true })
          .limit(this.batchSize);
        if (verificationTokens.length) {
          await tx.delete(emailVerificationTokens).where(inArray(emailVerificationTokens.id, verificationTokens.map((row) => row.id)));
          result.emailVerificationTokens = verificationTokens.length;
        }

        const resetTokens = await tx.select({ id: passwordResetTokens.id }).from(passwordResetTokens)
          .where(lt(passwordResetTokens.expiresAt, cutoff))
          .orderBy(asc(passwordResetTokens.expiresAt))
          .for('update', { skipLocked: true })
          .limit(this.batchSize);
        if (resetTokens.length) {
          await tx.delete(passwordResetTokens).where(inArray(passwordResetTokens.id, resetTokens.map((row) => row.id)));
          result.passwordResetTokens = resetTokens.length;
        }

        const challenges = await tx.select({ id: mfaLoginChallenges.id }).from(mfaLoginChallenges)
          .where(lt(mfaLoginChallenges.expiresAt, cutoff))
          .orderBy(asc(mfaLoginChallenges.expiresAt))
          .for('update', { skipLocked: true })
          .limit(this.batchSize);
        if (challenges.length) {
          await tx.delete(mfaLoginChallenges).where(inArray(mfaLoginChallenges.id, challenges.map((row) => row.id)));
          result.mfaLoginChallenges = challenges.length;
        }
        return result;
      });
    } finally {
      this.running = false;
    }
  }

  private scheduleNextRun(): void {
    if (!this.enabled || this.stopping) return;
    this.timer = setTimeout(() => { void this.runScheduledPass(); }, this.intervalMs);
    this.timer.unref();
  }

  private async runScheduledPass(): Promise<void> {
    try {
      const result = await this.runOnce();
      const deleted = Object.values(result).reduce((total, count) => total + count, 0);
      if (deleted > 0) this.logger.log(`Auth maintenance removed ${deleted} expired records: ${JSON.stringify(result)}.`);
    } catch (error) {
      const errorType = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(`Auth token/session cleanup failed (${errorType}); no active or unexpired records were intentionally removed.`);
    } finally {
      if (!this.stopping) this.scheduleNextRun();
    }
  }
}
