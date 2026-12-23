import type { Request, Response } from 'express';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { RefreshCookieCsrfGuard } from './refresh-cookie-csrf.guard.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { REFRESH_COOKIE, AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';

function throttleFor(method: string, key: string): unknown {
  const handler = (AuthController.prototype as unknown as Record<string, unknown>)[method];
  if (typeof handler !== 'function') throw new Error(`Missing auth controller method: ${method}`);
  return Reflect.getMetadata(key, handler);
}

describe('AuthController privileged MFA throttles', () => {
  it('limits password login and all MFA challenge endpoints to five requests per minute', () => {
    for (const method of ['login', 'beginMfaSetup', 'completeMfaSetup', 'verifyMfa']) {
      expect(throttleFor(method, 'THROTTLER:LIMITdefault')).toBe(5);
      expect(throttleFor(method, 'THROTTLER:TTLdefault')).toBe(60_000);
    }
  });
});

describe('AuthController MFA login cookie handling', () => {
  it('clears an existing refresh cookie when password login returns an MFA challenge', async () => {
    const challenge = {
      mfaRequired: true as const,
      mfaSetupRequired: true,
      challengeToken: 'challenge-token',
      expiresInSeconds: 300,
    };
    const auth = { login: vi.fn(async () => challenge) } as unknown as AuthService;
    const controller = new AuthController(auth);
    const clearCookie = vi.fn();
    const cookie = vi.fn();
    const response = { clearCookie, cookie } as unknown as Response;

    const result = await controller.login(
      { email: 'admin@example.org', password: 'Password123!' },
      { headers: { 'user-agent': 'test-agent' }, ip: '192.0.2.10' } as unknown as Request,
      response,
    );

    expect(result).toEqual(challenge);
    expect(clearCookie).toHaveBeenCalledWith(REFRESH_COOKIE, expect.objectContaining({
      httpOnly: true,
      sameSite: 'strict',
    }));
    expect(cookie).not.toHaveBeenCalled();
  });

  it('sets a fresh refresh cookie only after a normal login succeeds', async () => {
    const auth = {
      getRefreshTokenTtlMs: vi.fn(() => 30 * 24 * 60 * 60 * 1000),
      login: vi.fn(async () => ({
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        user: { id: 'candidate-1', role: 'candidate', roles: ['candidate'] },
      })),
    } as unknown as AuthService;
    const controller = new AuthController(auth);
    const clearCookie = vi.fn();
    const cookie = vi.fn();
    const response = { clearCookie, cookie } as unknown as Response;

    const result = await controller.login(
      { email: 'candidate@example.org', password: 'Password123!' },
      { headers: {}, ip: '192.0.2.11' } as unknown as Request,
      response,
    );

    expect(result).toEqual({
      accessToken: 'access-token',
      user: { id: 'candidate-1', role: 'candidate', roles: ['candidate'] },
    });
    expect(cookie).toHaveBeenCalledWith(
      REFRESH_COOKIE,
      'refresh-token',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'strict',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      }),
    );
    expect(clearCookie).not.toHaveBeenCalled();
  });
});


describe('AuthController account deletion endpoints', () => {
  it('requires a JWT session and applies strict throttles to deletion actions', () => {
    for (const method of ['accountDeletionStatus', 'requestAccountDeletion', 'cancelAccountDeletion']) {
      const handler = (AuthController.prototype as unknown as Record<string, unknown>)[method];
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(JwtAuthGuard);
    }
    expect(throttleFor('requestAccountDeletion', 'THROTTLER:LIMITdefault')).toBe(3);
    expect(throttleFor('cancelAccountDeletion', 'THROTTLER:LIMITdefault')).toBe(3);
    expect(throttleFor('cancelAccountDeletionByCredentials', 'THROTTLER:LIMITdefault')).toBe(3);
    const handlers = AuthController.prototype as unknown as Record<string, unknown>;
    expect(Reflect.getMetadata(GUARDS_METADATA, handlers['cancelAccountDeletionByCredentials'])).toBeUndefined();
    const statusHandler = handlers['accountDeletionStatus'];
    const cancelHandler = handlers['cancelAccountDeletion'];
    const requestHandler = handlers['requestAccountDeletion'];
    const meHandler = handlers['me'];
    expect(Reflect.getMetadata('allowDeletionPending', statusHandler)).toBe(true);
    expect(Reflect.getMetadata('allowDeletionPending', cancelHandler)).toBe(true);
    expect(Reflect.getMetadata('allowDeletionPending', meHandler)).toBe(true);
    expect(Reflect.getMetadata('allowDeletionPending', requestHandler)).toBeUndefined();
  });

  it('supports credential-based deletion cancellation when the original session is unavailable', async () => {
    const proof = { email: 'candidate@example.org', password: 'StrongPassword123!', code: '123456' };
    const cancelAccountDeletionByCredentials = vi.fn(async () => ({ message: 'generic' }));
    const controller = new AuthController({ cancelAccountDeletionByCredentials } as unknown as AuthService);

    await expect(controller.cancelAccountDeletionByCredentials(proof)).resolves.toEqual({ message: 'generic' });
    expect(cancelAccountDeletionByCredentials).toHaveBeenCalledWith(proof);
  });

  it('returns the authenticated identity for a deletion-pending session through the narrow account-me path', async () => {
    const getUser = vi.fn(async () => ({ id: 'user-1', status: 'deletion_pending' }));
    const controller = new AuthController({ getUser } as unknown as AuthService);
    const user = { id: 'user-1', role: 'candidate', roles: ['candidate'], sessionId: 'session-1' };

    await expect(controller.me(user)).resolves.toEqual({ id: 'user-1', status: 'deletion_pending' });
    expect(getUser).toHaveBeenCalledWith('user-1', 'candidate', false, true);
  });

  it('passes the authenticated subject, session and fresh-auth proof to the service', async () => {
    const proof = { password: 'StrongPassword123!', code: '123456' };
    const requestAccountDeletion = vi.fn(async () => ({ id: 'request-1', status: 'requested' }));
    const cancelAccountDeletion = vi.fn(async () => ({ id: 'request-1', status: 'cancelled' }));
    const getAccountDeletionRequest = vi.fn(async () => null);
    const auth = {
      requestAccountDeletion,
      cancelAccountDeletion,
      getAccountDeletionRequest,
    } as unknown as AuthService;
    const controller = new AuthController(auth);
    const user = { id: 'user-1', role: 'candidate', roles: ['candidate'], sessionId: 'session-1' };

    await expect(controller.requestAccountDeletion(user, proof)).resolves.toEqual({
      id: 'request-1',
      status: 'requested',
    });
    expect(requestAccountDeletion).toHaveBeenCalledWith('user-1', 'session-1', proof);
    await expect(controller.cancelAccountDeletion(user, proof)).resolves.toEqual({
      id: 'request-1',
      status: 'cancelled',
    });
    expect(cancelAccountDeletion).toHaveBeenCalledWith('user-1', proof);
    await expect(controller.accountDeletionStatus(user)).resolves.toBeNull();
  });
});

describe('AuthController refresh-cookie CSRF protection', () => {
  it('protects every endpoint that sets, rotates, or clears the refresh cookie', () => {
    for (const method of ['login', 'completeMfaSetup', 'verifyMfa', 'refresh', 'logout']) {
      const handler = (AuthController.prototype as unknown as Record<string, unknown>)[method];
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(RefreshCookieCsrfGuard);
    }
  });
});
