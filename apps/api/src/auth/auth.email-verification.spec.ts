import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, emailVerificationTokens, passwordResetTokens, users } from '../database/schema.js';
import { AuthService } from './auth.service.js';

describe('AuthService email verification and password recovery', () => {
  it('serializes concurrent password-reset requests and enforces cooldown under the user lock', async () => {
    const account = {
      id: 'active-user-1',
      status: 'active',
      emailVerifiedAt: new Date(),
    };
    const resetTokens: Array<Record<string, unknown>> = [];
    let transactionQueue = Promise.resolve();

    function select() {
      let table: unknown;
      const builder = {
        from(nextTable: unknown) { table = nextTable; return builder; },
        where() { return builder; },
        for() { return builder; },
        limit: async () => table === users ? [account] : table === passwordResetTokens ? resetTokens : [],
      };
      return builder;
    }

    const tx = {
      select,
      update(table: unknown) {
        let values: Record<string, unknown> = {};
        const builder = {
          set(nextValues: Record<string, unknown>) { values = nextValues; return builder; },
          where: async () => {
            if (table === passwordResetTokens) {
              for (const token of resetTokens) {
                if (!token.consumedAt) Object.assign(token, values);
              }
            }
          },
        };
        return builder;
      },
      insert(table: unknown) {
        return {
          values: async (values: Record<string, unknown>) => {
            if (table === passwordResetTokens) {
              resetTokens.push({
                id: `reset-${resetTokens.length + 1}`,
                createdAt: new Date(),
                consumedAt: null,
                ...values,
              });
            }
          },
        };
      },
    };
    const db = {
      select,
      transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
        let release!: () => void;
        const previous = transactionQueue;
        transactionQueue = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        try {
          return await callback(tx);
        } finally {
          release();
        }
      },
    } as unknown as KarbanDatabase;
    const config = { get: (key: string, fallback?: string) => key === 'NODE_ENV' ? 'test' : fallback } as ConfigService;
    const service = new AuthService(db, {} as JwtService, config, {} as never);

    const results = await Promise.all([
      service.requestPasswordReset({ email: 'person@example.com' }),
      service.requestPasswordReset({ email: 'person@example.com' }),
    ]);

    expect(results.filter((result) => result.devResetToken)).toHaveLength(1);
    expect(resetTokens).toHaveLength(1);
    expect(resetTokens[0]?.consumedAt).toBeNull();
  });

  it('allows only one of two concurrent resets using different valid tokens', async () => {
    const account = {
      id: 'active-user-2',
      status: 'active',
      emailVerifiedAt: new Date(),
      passwordHash: 'old-password-hash',
    };
    const rawTokens = ['reset-token-one', 'reset-token-two'];
    const resetTokens = rawTokens.map((rawToken, index) => ({
      id: `reset-${index + 1}`,
      userId: account.id,
      tokenHash: createHash('sha256').update(rawToken).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null as Date | null,
    }));
    let lookupIndex = 0;
    let transactionQueue = Promise.resolve();

    function select() {
      let table: unknown;
      const builder = {
        from(nextTable: unknown) { table = nextTable; return builder; },
        where() { return builder; },
        for() { return builder; },
        limit: async () => {
          if (table === users) return [account];
          if (table === passwordResetTokens) return [resetTokens[lookupIndex++]];
          return [];
        },
      };
      return builder;
    }

    const tx = {
      select,
      update(table: unknown) {
        let values: Record<string, unknown> = {};
        const builder = {
          set(nextValues: Record<string, unknown>) { values = nextValues; return builder; },
          where() {
            const changed: Array<Record<string, unknown>> = [];
            if (table === passwordResetTokens) {
              for (const token of resetTokens) {
                if (!token.consumedAt) {
                  Object.assign(token, values);
                  changed.push(token);
                }
              }
            } else if (table === users) {
              Object.assign(account, values);
              changed.push(account);
            }
            return { returning: async () => changed };
          },
        };
        return builder;
      },
      insert(table: unknown) {
        return { values: async () => { if (table !== auditLogs) throw new Error('Unexpected insert table'); } };
      },
    };
    const db = {
      select,
      transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
        let release!: () => void;
        const previous = transactionQueue;
        transactionQueue = new Promise<void>((resolve) => { release = resolve; });
        await previous;
        try {
          return await callback(tx);
        } finally {
          release();
        }
      },
    } as unknown as KarbanDatabase;
    const config = { get: (key: string, fallback?: string) => key === 'NODE_ENV' ? 'test' : fallback } as ConfigService;
    const service = new AuthService(db, {} as JwtService, config, {} as never);

    const results = await Promise.allSettled([
      service.resetPassword(rawTokens[0]!, 'New-Strong-Password-42'),
      service.resetPassword(rawTokens[1]!, 'Another-Strong-Password-43'),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(resetTokens.every((token) => token.consumedAt instanceof Date)).toBe(true);
    expect(account.passwordHash).not.toBe('old-password-hash');
  });

  it('rolls back token consumption when the conditional account activation updates no row', async () => {
    const rawToken = 'rollback-verification-token';
    const tokenRecord = {
      id: 'verification-rollback-1',
      userId: 'pending-user-1',
      tokenHash: createHash('sha256').update(rawToken).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null as Date | null,
    };
    const account = { status: 'pending', emailVerifiedAt: null as Date | null };

    function select() {
      let table: unknown;
      const builder = {
        from(nextTable: unknown) { table = nextTable; return builder; },
        where() { return builder; },
        for() { return builder; },
        limit: async () => table === emailVerificationTokens ? [tokenRecord] : table === users ? [account] : [],
      };
      return builder;
    }

    const tx = {
      select,
      update(table: unknown) {
        let values: Record<string, unknown> = {};
        const builder = {
          set(nextValues: Record<string, unknown>) { values = nextValues; return builder; },
          where() {
            return {
              returning: async () => {
                if (table === emailVerificationTokens) {
                  Object.assign(tokenRecord, values);
                  return [{ id: tokenRecord.id }];
                }
                return [];
              },
            };
          },
        };
        return builder;
      },
    };
    const db = {
      select,
      transaction: async (callback: (transaction: unknown) => Promise<unknown>) => {
        try {
          return await callback(tx);
        } catch (error) {
          tokenRecord.consumedAt = null;
          account.status = 'pending';
          account.emailVerifiedAt = null;
          throw error;
        }
      },
    } as unknown as KarbanDatabase;
    const config = { get: (_key: string, fallback?: string) => fallback } as ConfigService;
    const service = new AuthService(db, {} as JwtService, config, {} as never);

    await expect(service.verifyEmail(rawToken)).rejects.toBeInstanceOf(UnauthorizedException);

    expect(tokenRecord.consumedAt).toBeNull();
    expect(account.status).toBe('pending');
    expect(account.emailVerifiedAt).toBeNull();
  });

  it('does not activate a suspended account or consume its valid verification token', async () => {
    const rawToken = 'valid-verification-token';
    const tokenRecord = {
      id: 'verification-1',
      userId: 'user-1',
      tokenHash: createHash('sha256').update(rawToken).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
      consumedAt: null,
    };
    const account = { status: 'suspended', emailVerifiedAt: null };
    const tokenUpdate = vi.fn();

    function select() {
      let table: unknown;
      const builder = {
        from(nextTable: unknown) { table = nextTable; return builder; },
        where() { return builder; },
        for() { return builder; },
        limit: async () => table === emailVerificationTokens ? [tokenRecord] : table === users ? [account] : [],
      };
      return builder;
    }

    const tx = {
      select,
      update(table: unknown) {
        return {
          set() {
            return {
              where() {
                tokenUpdate(table);
                return { returning: async () => [] };
              },
            };
          },
        };
      },
    };
    const db = {
      select,
      transaction: async (callback: (transaction: unknown) => Promise<unknown>) => callback(tx),
    } as unknown as KarbanDatabase;
    const config = { get: (_key: string, fallback?: string) => fallback } as ConfigService;
    const service = new AuthService(db, {} as JwtService, config, {} as never);

    await expect(service.verifyEmail(rawToken)).rejects.toBeInstanceOf(UnauthorizedException);

    expect(account.status).toBe('suspended');
    expect(account.emailVerifiedAt).toBeNull();
    expect(tokenRecord.consumedAt).toBeNull();
    expect(tokenUpdate).not.toHaveBeenCalled();
  });
});
