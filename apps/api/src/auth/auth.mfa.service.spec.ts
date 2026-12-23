import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { createHash } from 'node:crypto';
import * as argon2 from 'argon2';
import type { KarbanDatabase } from '../database/database.module.js';
import {
  auditLogs,
  mfaLoginChallenges,
  mfaRecoveryCodes,
  passwordResetTokens,
  refreshSessions,
  userMfa,
  userRoles,
  users,
} from '../database/schema.js';
import {
  decryptTotpSecret,
  generateTotpCode,
  hashRecoveryCode,
} from './mfa-crypto.js';
import { AuthService } from './auth.service.js';

const PASSWORD = 'Correct-Horse-Battery-42';
const MFA_KEY = 'ab'.repeat(32);

type UserRecord = {
  id: string;
  email: string;
  phone: string | null;
  passwordHash: string;
  role: 'admin' | 'support' | 'candidate' | 'employer';
  status: 'active' | 'suspended';
  emailVerifiedAt: Date;
  lastLoginAt?: Date;
};

function createHarness(options: {
  user: UserRecord;
  roles: Array<{ role: UserRecord['role'] }>;
  mfa?: Record<string, unknown>;
  sessions?: Array<Record<string, unknown>>;
  challenges?: Array<Record<string, unknown>>;
  resetTokens?: Array<Record<string, unknown>>;
  refreshRotationConflict?: boolean;
}): {
  db: KarbanDatabase;
  state: {
    user: UserRecord;
    roles: Array<{ role: UserRecord['role'] }>;
    mfa?: Record<string, unknown>;
    challenges: Array<Record<string, unknown>>;
    resetTokens: Array<Record<string, unknown>>;
    recoveryCodes: Array<Record<string, unknown>>;
    sessions: Array<Record<string, unknown>>;
    audit: Array<Record<string, unknown>>;
  };
} {
  const state = {
    user: options.user,
    roles: options.roles,
    mfa: options.mfa,
    challenges: options.challenges ?? [],
    resetTokens: options.resetTokens ?? [],
    recoveryCodes: [] as Array<Record<string, unknown>>,
    sessions: options.sessions ?? [],
    audit: [] as Array<Record<string, unknown>>,
  };

  function rowsFor(table: unknown): Array<Record<string, unknown>> {
    if (table === users) return [state.user as unknown as Record<string, unknown>];
    if (table === userRoles) return state.roles as unknown as Array<Record<string, unknown>>;
    if (table === userMfa) return state.mfa ? [state.mfa] : [];
    if (table === mfaLoginChallenges) {
      return state.challenges.filter((row) => !row.consumedAt) as Array<Record<string, unknown>>;
    }
    if (table === mfaRecoveryCodes) {
      return state.recoveryCodes.filter((row) => !row.usedAt) as Array<Record<string, unknown>>;
    }
    if (table === passwordResetTokens) {
      return state.resetTokens.filter((row) => !row.consumedAt);
    }
    if (table === refreshSessions) return state.sessions;
    return [];
  }

  function select() {
    let table: unknown;
    let resolveQuery!: (rows: Array<Record<string, unknown>>) => void;
    const promise = new Promise<Array<Record<string, unknown>>>((resolve) => {
      resolveQuery = resolve;
    });
    const builder = Object.assign(promise, {
      from(nextTable: unknown) {
        table = nextTable;
        resolveQuery(rowsFor(table));
        return builder;
      },
      innerJoin() { return builder; },
      where() { return builder; },
      for() { return builder; },
      limit: async () => rowsFor(table).slice(0, 1),
    });
    return builder;
  }

  function insert(table: unknown) {
    return {
      values(values: unknown) {
        let inserted: Record<string, unknown>[] = [];
        if (table === mfaLoginChallenges) {
          const row = {
            id: `challenge-${state.challenges.length + 1}`,
            attempts: 0,
            consumedAt: null,
            createdAt: new Date(),
            ...(values as Record<string, unknown>),
          };
          state.challenges.push(row);
          inserted = [row];
        } else if (table === userMfa) {
          state.mfa = { lastTotpCounter: -1, enabledAt: null, ...(values as Record<string, unknown>) };
          inserted = [state.mfa];
        } else if (table === mfaRecoveryCodes) {
          const valuesList = Array.isArray(values) ? values : [values];
          for (const item of valuesList) {
            state.recoveryCodes.push({
              id: `recovery-${state.recoveryCodes.length + 1}`,
              usedAt: null,
              createdAt: new Date(),
              ...(item as Record<string, unknown>),
            });
          }
          inserted = state.recoveryCodes.slice(-valuesList.length);
        } else if (table === refreshSessions) {
          const row = { id: `session-${state.sessions.length + 1}`, ...(values as Record<string, unknown>) };
          state.sessions.push(row);
          inserted = [row];
        } else if (table === auditLogs) {
          const row = values as Record<string, unknown>;
          state.audit.push(row);
          inserted = [row];
        }

        const result = Promise.resolve(undefined);
        return Object.assign(result, {
          returning: async () => inserted,
          onConflictDoNothing: async () => ({ returning: async () => inserted }),
          onConflictDoUpdate: async () => undefined,
        });
      },
    };
  }

  function update(table: unknown) {
    let values: Record<string, unknown> = {};
    let changed: Array<Record<string, unknown>> = [];
    const builder = {
      set(nextValues: Record<string, unknown>) { values = nextValues; return builder; },
      where() {
        changed = [];
        if (table === users) {
          Object.assign(state.user, values);
          changed = [state.user as unknown as Record<string, unknown>];
        } else if (table === userMfa && state.mfa) {
          const oldCounter = Number(state.mfa.lastTotpCounter ?? -1);
          const nextCounter = values.lastTotpCounter;
          if (typeof nextCounter !== 'number' || nextCounter > oldCounter) {
            Object.assign(state.mfa, values);
            changed = [state.mfa];
          }
        } else if (table === mfaLoginChallenges) {
          for (const row of state.challenges) {
            if (!row.consumedAt) {
              Object.assign(row, values);
              changed.push(row);
            }
          }
        } else if (table === mfaRecoveryCodes) {
          const row = state.recoveryCodes.find((item) => !item.usedAt);
          if (row) {
            Object.assign(row, values);
            changed = [row];
          }
        } else if (table === passwordResetTokens) {
          for (const row of state.resetTokens) {
            if (!row.consumedAt) {
              Object.assign(row, values);
              changed.push(row);
            }
          }
        } else if (table === refreshSessions) {
          if (options.refreshRotationConflict) {
            const racedSession = state.sessions.find((row) => !row.revokedAt);
            if (racedSession) {
              Object.assign(racedSession, {
                revokedAt: new Date(),
                replacedBySessionId: 'winning-successor-session',
              });
            }
          } else {
            for (const row of state.sessions) {
              if (!row.revokedAt) {
                Object.assign(row, values);
                changed.push(row);
              }
            }
          }
        }
        const result = Promise.resolve(undefined);
        return Object.assign(result, {
          returning: async () => changed,
        });
      },
    };
    return builder;
  }

  const tx = {
    select,
    insert,
    update,
    delete: (table: unknown) => ({
      where: async () => {
        if (table === mfaLoginChallenges) {
          state.challenges = state.challenges.filter((row) =>
            (row.expiresAt as Date) > new Date(),
          );
        }
      },
    }),
  };
  const db = {
    ...tx,
    transaction: async (callback: (transaction: unknown) => Promise<unknown>) => callback(tx),
  } as unknown as KarbanDatabase;

  return { db, state };
}

function service(db: KarbanDatabase, environment = 'production'): AuthService {
  const config = {
    get: (key: string, fallback?: string) => ({
      NODE_ENV: environment,
      MFA_ENCRYPTION_KEY: MFA_KEY,
      JWT_ACCESS_TTL: '15m',
      REFRESH_TOKEN_TTL_DAYS: '30',
    })[key] ?? fallback,
  } as ConfigService;
  const jwt = {
    signAsync: vi.fn(async () => 'signed-access-token'),
  } as unknown as JwtService;
  return new AuthService(db, jwt, config, {} as never);
}

describe('AuthService privileged MFA flow', () => {
  let passwordHash: string;

  beforeAll(async () => {
    passwordHash = await argon2.hash(PASSWORD, {
      type: argon2.argon2id,
      memoryCost: 1024,
      timeCost: 1,
      parallelism: 1,
    });
  });

  function adminUser(): UserRecord {
    return {
      id: 'admin-1',
      email: 'admin@karban-production.com',
      phone: null,
      passwordHash,
      role: 'admin',
      status: 'active',
      emailVerifiedAt: new Date(),
    };
  }

  it('returns an enrollment challenge instead of a session for an admin without MFA', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
    });
    const result = await service(harness.db).login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      { ipAddress: '127.0.0.1' },
    );

    expect(result).toMatchObject({
      mfaRequired: true,
      mfaSetupRequired: true,
      expiresInSeconds: 300,
    });
    if (!result.mfaRequired) throw new Error('Expected MFA setup challenge.');
    expect(result.challengeToken).toHaveLength(43);
    expect(harness.state.challenges).toHaveLength(1);
    expect(harness.state.challenges[0]?.tokenHash).toBe(
      createHash('sha256').update(result.challengeToken).digest('hex'),
    );
    expect(harness.state.sessions).toHaveLength(0);
  });

  it('invalidates prior login challenges when a new privileged login challenge is issued', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
    });
    const auth = service(harness.db);
    const first = await auth.login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      {},
    );
    const second = await auth.login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      {},
    );

    if (!first.mfaRequired || !second.mfaRequired) throw new Error('Expected MFA challenges.');
    expect(first.challengeToken).not.toBe(second.challengeToken);
    expect(harness.state.challenges).toHaveLength(2);
    expect(harness.state.challenges[0]?.consumedAt).toBeInstanceOf(Date);
    expect(harness.state.challenges[1]?.consumedAt).toBeNull();
  });

  it('does not require MFA for non-privileged candidate accounts', async () => {
    const user = { ...adminUser(), id: 'candidate-1', role: 'candidate' as const };
    const harness = createHarness({ user, roles: [{ role: 'candidate' }] });
    const result = await service(harness.db, 'development').login(
      { email: user.email, password: PASSWORD },
      {},
    );

    expect(result).toMatchObject({
      accessToken: 'signed-access-token',
      user: { id: 'candidate-1', role: 'candidate' },
    });
    expect(harness.state.sessions).toHaveLength(1);
    expect(harness.state.sessions[0]?.mfaVerifiedAt).toBeUndefined();
  });

  it('encrypts the pending TOTP secret and enables MFA with one-time recovery codes', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
    });
    const auth = service(harness.db);
    const login = await auth.login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      {},
    );
    if (!login.mfaRequired) throw new Error('Expected MFA setup challenge.');

    const setup = await auth.beginMfaSetup(login.challengeToken);
    expect(setup.otpauthUri).toContain('otpauth://totp/');
    expect(setup.otpauthUri).toContain('algorithm=SHA1');
    expect(harness.state.mfa?.pendingSecretCiphertext).toBeDefined();
    expect(harness.state.mfa?.pendingSecretCiphertext).not.toBe(setup.secret);

    const code = generateTotpCode(setup.secret, Math.floor(Date.now() / 30_000));
    const completed = await auth.completeMfaSetup(login.challengeToken, code, {
      userAgent: 'MFA test',
    });

    expect(completed).toMatchObject({
      accessToken: 'signed-access-token',
      user: { id: 'admin-1', role: 'admin' },
    });
    expect(completed.recoveryCodes).toHaveLength(10);
    expect(harness.state.mfa?.enabledAt).toBeInstanceOf(Date);
    expect(harness.state.mfa?.pendingSecretCiphertext).toBeNull();
    expect(harness.state.mfa?.secretCiphertext).not.toBe(setup.secret);
    expect(decryptTotpSecret(
      String(harness.state.mfa?.secretCiphertext),
      Buffer.from(MFA_KEY, 'hex'),
    )).toBe(setup.secret);
    expect(harness.state.recoveryCodes).toHaveLength(10);
    expect(harness.state.recoveryCodes.some((row) => completed.recoveryCodes?.includes(String(row.codeHash)))).toBe(false);
    expect(harness.state.sessions).toHaveLength(1);
    expect(harness.state.sessions[0]?.mfaVerifiedAt).toBeInstanceOf(Date);
    expect(harness.state.challenges[0]?.consumedAt).toBeInstanceOf(Date);
    expect(harness.state.audit.some((row) => row.action === 'auth.mfa_enabled')).toBe(true);
  });

  it('requires MFA on the next admin login and consumes a recovery code only once', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
    });
    const auth = service(harness.db);
    const setupLogin = await auth.login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      {},
    );
    if (!setupLogin.mfaRequired) throw new Error('Expected setup challenge.');
    const setup = await auth.beginMfaSetup(setupLogin.challengeToken);
    const setupCode = generateTotpCode(setup.secret, Math.floor(Date.now() / 30_000));
    const enabled = await auth.completeMfaSetup(setupLogin.challengeToken, setupCode, {});
    const recoveryCode = enabled.recoveryCodes![0]!;

    const secondLogin = await auth.login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      {},
    );
    expect(secondLogin).toMatchObject({ mfaRequired: true, mfaSetupRequired: false });
    if (!secondLogin.mfaRequired) throw new Error('Expected MFA login challenge.');

    const loggedIn = await auth.verifyMfaLogin(secondLogin.challengeToken, undefined, recoveryCode, {});
    expect(loggedIn).toMatchObject({
      accessToken: 'signed-access-token',
      user: { id: 'admin-1', role: 'admin' },
    });
    expect(harness.state.sessions).toHaveLength(2);
    expect(harness.state.sessions[1]?.mfaVerifiedAt).toBeInstanceOf(Date);
    expect(harness.state.recoveryCodes.find((row) => row.codeHash === hashRecoveryCode(recoveryCode))?.usedAt)
      .toBeInstanceOf(Date);
    expect(harness.state.challenges.filter((row) => !row.consumedAt)).toHaveLength(0);
  });

  it('rejects an admin session that predates MFA verification', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      mfa: {
        userId: 'admin-1',
        secretCiphertext: 'encrypted-secret',
        enabledAt: new Date(),
        lastTotpCounter: 10,
      },
      sessions: [{
        id: 'old-session',
        userId: 'admin-1',
        activeRole: 'admin',
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        mfaVerifiedAt: null,
      }],
    });

    await expect(service(harness.db).assertAccessSession('admin-1', 'old-session', 'admin'))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts an admin session only when MFA is enabled and the session carries its verification timestamp', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      mfa: {
        userId: 'admin-1',
        secretCiphertext: 'encrypted-secret',
        enabledAt: new Date(),
        lastTotpCounter: 10,
      },
      sessions: [{
        id: 'mfa-session',
        userId: 'admin-1',
        activeRole: 'admin',
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        mfaVerifiedAt: new Date(),
      }],
    });

    await expect(service(harness.db).assertAccessSession('admin-1', 'mfa-session', 'admin'))
      .resolves.toBeUndefined();
  });

  it('allows a suspended user to rotate a session for the appeal-only route', async () => {
    const rawToken = 'suspended-user-refresh-token';
    const suspendedUser: UserRecord = {
      id: 'candidate-suspended',
      email: 'candidate@example.test',
      phone: null,
      passwordHash,
      role: 'candidate',
      status: 'suspended',
      emailVerifiedAt: new Date(),
    };
    const harness = createHarness({
      user: suspendedUser,
      roles: [{ role: 'candidate' }],
      sessions: [{
        id: 'suspended-session',
        userId: 'candidate-suspended',
        activeRole: 'candidate',
        tokenHash: createHash('sha256').update(rawToken).digest('hex'),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
      }],
    });

    await expect(service(harness.db).refresh(rawToken, {})).resolves.toMatchObject({
      accessToken: 'signed-access-token',
      refreshToken: expect.any(String),
    });
    expect(harness.state.sessions).toHaveLength(2);
  });

  it('revokes and rejects an old privileged refresh session without MFA verification', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      mfa: {
        userId: 'admin-1',
        secretCiphertext: 'encrypted-secret',
        enabledAt: new Date(),
        lastTotpCounter: 10,
      },
      sessions: [{
        id: 'old-refresh-session',
        userId: 'admin-1',
        activeRole: 'admin',
        tokenHash: createHash('sha256').update('old-refresh-token').digest('hex'),
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        mfaVerifiedAt: null,
      }],
    });

    await expect(service(harness.db).refresh('old-refresh-token', {}))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(harness.state.sessions[0]?.revokedAt).toBeInstanceOf(Date);
    expect(harness.state.sessions).toHaveLength(1);
  });

  it('does not revoke new sessions when an administratively revoked refresh token is reused', async () => {
    const rawToken = 'revoked-by-password-reset';
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      sessions: [
        {
          id: 'revoked-session',
          userId: 'admin-1',
          activeRole: 'admin',
          tokenHash: createHash('sha256').update(rawToken).digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: new Date(),
          replacedBySessionId: null,
        },
        {
          id: 'new-login-session',
          userId: 'admin-1',
          activeRole: 'admin',
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null,
        },
      ],
    });

    await expect(service(harness.db).refresh(rawToken, {})).rejects.toBeInstanceOf(UnauthorizedException);

    expect(harness.state.sessions[1]?.revokedAt).toBeNull();
  });

  it('does not revoke the winning session when a concurrent refresh wins the rotation race', async () => {
    const rawToken = 'concurrent-refresh-token';
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      refreshRotationConflict: true,
      sessions: [
        {
          id: 'racing-session',
          userId: 'admin-1',
          activeRole: 'admin',
          tokenHash: createHash('sha256').update(rawToken).digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null,
          replacedBySessionId: null,
        },
        {
          id: 'winning-successor-session',
          userId: 'admin-1',
          activeRole: 'admin',
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null,
        },
      ],
    });

    await expect(service(harness.db).refresh(rawToken, {})).rejects.toBeInstanceOf(UnauthorizedException);

    expect(harness.state.sessions[0]?.revokedAt).toBeInstanceOf(Date);
    expect(harness.state.sessions[1]?.revokedAt).toBeNull();
  });

  it('revokes active sessions when a rotated refresh token is reused', async () => {
    const rawToken = 'replayed-rotated-token';
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      sessions: [
        {
          id: 'rotated-session',
          userId: 'admin-1',
          activeRole: 'admin',
          tokenHash: createHash('sha256').update(rawToken).digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: new Date(),
          replacedBySessionId: 'successor-session',
        },
        {
          id: 'successor-session',
          userId: 'admin-1',
          activeRole: 'admin',
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null,
        },
      ],
    });

    await expect(service(harness.db).refresh(rawToken, {})).rejects.toBeInstanceOf(UnauthorizedException);

    expect(harness.state.sessions[1]?.revokedAt).toBeInstanceOf(Date);
  });

  it('invalidates outstanding MFA challenges when a password is reset', async () => {
    const resetToken = 'password-reset-token';
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
      resetTokens: [
        {
          id: 'reset-1',
          userId: 'admin-1',
          tokenHash: createHash('sha256').update(resetToken).digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
          consumedAt: null,
        },
        {
          id: 'reset-2',
          userId: 'admin-1',
          tokenHash: createHash('sha256').update('concurrent-reset-token').digest('hex'),
          expiresAt: new Date(Date.now() + 60_000),
          consumedAt: null,
        },
      ],
      challenges: [{
        id: 'challenge-before-reset',
        userId: 'admin-1',
        activeRole: 'admin',
        purpose: 'login',
        tokenHash: createHash('sha256').update('old-mfa-challenge').digest('hex'),
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        consumedAt: null,
      }],
      sessions: [{
        id: 'existing-session',
        userId: 'admin-1',
        activeRole: 'admin',
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
      }],
    });

    await service(harness.db).resetPassword(resetToken, 'New-Strong-Password-42');

    expect(harness.state.resetTokens).toHaveLength(2);
    expect(harness.state.resetTokens.every((row) => row.consumedAt instanceof Date)).toBe(true);
    expect(harness.state.challenges[0]?.consumedAt).toBeInstanceOf(Date);
    expect(harness.state.sessions[0]?.revokedAt).toBeInstanceOf(Date);
    expect(harness.state.audit.some((row) => row.action === 'auth.password_reset')).toBe(true);
  });

  it('does not reset the password or consume a reset token for a suspended account', async () => {
    const resetToken = 'suspended-account-reset-token';
    const originalPasswordHash = adminUser().passwordHash;
    const harness = createHarness({
      user: { ...adminUser(), status: 'suspended' },
      roles: [{ role: 'admin' }],
      resetTokens: [{
        id: 'suspended-reset-1',
        userId: 'admin-1',
        tokenHash: createHash('sha256').update(resetToken).digest('hex'),
        expiresAt: new Date(Date.now() + 60_000),
        consumedAt: null,
      }],
    });

    await expect(service(harness.db).resetPassword(resetToken, 'New-Strong-Password-42'))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(harness.state.user.status).toBe('suspended');
    expect(harness.state.user.passwordHash).toBe(originalPasswordHash);
    expect(harness.state.resetTokens[0]?.consumedAt).toBeNull();
  });

  it('locks an enrollment challenge after five invalid TOTP attempts', async () => {
    const harness = createHarness({
      user: adminUser(),
      roles: [{ role: 'admin' }],
    });
    const auth = service(harness.db);
    const login = await auth.login(
      { email: 'admin@karban-production.com', password: PASSWORD },
      {},
    );
    if (!login.mfaRequired) throw new Error('Expected setup challenge.');
    await auth.beginMfaSetup(login.challengeToken);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(auth.completeMfaSetup(login.challengeToken, '000000', {}))
        .rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(harness.state.challenges[0]?.attempts).toBe(5);
    expect(harness.state.challenges[0]?.consumedAt).toBeInstanceOf(Date);
    expect(harness.state.sessions).toHaveLength(0);
  });
});
