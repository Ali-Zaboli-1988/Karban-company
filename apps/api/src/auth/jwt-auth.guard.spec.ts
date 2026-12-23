import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import type { Reflector } from '@nestjs/core';
import type { AuthenticatedUser } from './current-user.decorator.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import type { AuthService } from './auth.service.js';

function context(request: { headers: Record<string, string>; user?: AuthenticatedUser }) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
    }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

const payload = {
  sub: 'user-1',
  role: 'candidate' as const,
  sid: 'session-1',
};

const currentUser: AuthenticatedUser = {
  id: 'user-1',
  role: 'candidate',
  roles: ['candidate', 'employer'],
  sessionId: 'session-1',
};

describe('JwtAuthGuard session binding', () => {
  it('requires a session id and rejects legacy sessionless access tokens', async () => {
    const jwt = { verifyAsync: vi.fn(async () => ({ sub: 'user-1', role: 'candidate' })) };
    const auth = {
      getUser: vi.fn(async () => currentUser),
      assertAccessSession: vi.fn(async () => undefined),
    };
    const guard = new JwtAuthGuard(jwt as unknown as JwtService, auth as unknown as AuthService, { getAllAndOverride: vi.fn(() => false) } as unknown as Reflector);

    await expect(guard.canActivate(context({
      headers: { authorization: 'Bearer token' },
    }))).rejects.toBeInstanceOf(UnauthorizedException);

    expect(auth.getUser).not.toHaveBeenCalled();
    expect(auth.assertAccessSession).not.toHaveBeenCalled();
  });

  it('checks the refresh session and binds the authenticated request user to its active role', async () => {
    const jwt = { verifyAsync: vi.fn(async () => payload) };
    const auth = {
      getUser: vi.fn(async () => currentUser),
      assertAccessSession: vi.fn(async () => undefined),
    };
    const request = { headers: { authorization: 'Bearer token' } };
    const guard = new JwtAuthGuard(jwt as unknown as JwtService, auth as unknown as AuthService, { getAllAndOverride: vi.fn(() => false) } as unknown as Reflector);

    await expect(guard.canActivate(context(request))).resolves.toBe(true);

    expect(auth.getUser).toHaveBeenCalledWith('user-1', 'candidate', false, false);
    expect(auth.assertAccessSession).toHaveBeenCalledWith('user-1', 'session-1', 'candidate');
    expect(request.user).toEqual(currentUser);
    expect(request.user?.sessionId).toBe('session-1');
  });

  it('allows a suspended account only when the route explicitly opts into appeal access', async () => {
    const jwt = { verifyAsync: vi.fn(async () => payload) };
    const auth = {
      getUser: vi.fn(async () => currentUser),
      assertAccessSession: vi.fn(async () => undefined),
    };
    const reflector = { getAllAndOverride: vi.fn((key: string) => key === 'karban:allow-suspended') };
    const request = { headers: { authorization: 'Bearer token' } };
    const guard = new JwtAuthGuard(jwt as unknown as JwtService, auth as unknown as AuthService, reflector as unknown as Reflector);

    await expect(guard.canActivate(context(request))).resolves.toBe(true);
    expect(auth.getUser).toHaveBeenCalledWith('user-1', 'candidate', true, false);
    expect(auth.assertAccessSession).toHaveBeenCalledWith('user-1', 'session-1', 'candidate');
  });

  it('allows a deletion-pending account only when the route explicitly opts into deletion access', async () => {
    const jwt = { verifyAsync: vi.fn(async () => payload) };
    const auth = {
      getUser: vi.fn(async () => currentUser),
      assertAccessSession: vi.fn(async () => undefined),
    };
    const reflector = { getAllAndOverride: vi.fn((key: string) => key === 'allowDeletionPending') };
    const request = { headers: { authorization: 'Bearer token' } };
    const guard = new JwtAuthGuard(jwt as unknown as JwtService, auth as unknown as AuthService, reflector as unknown as Reflector);

    await expect(guard.canActivate(context(request))).resolves.toBe(true);
    expect(auth.getUser).toHaveBeenCalledWith('user-1', 'candidate', false, true);
  });

  it('rejects access tokens whose session has been revoked or switched to another role', async () => {
    const jwt = { verifyAsync: vi.fn(async () => payload) };
    const auth = {
      getUser: vi.fn(async () => currentUser),
      assertAccessSession: vi.fn(async () => { throw new UnauthorizedException(); }),
    };
    const guard = new JwtAuthGuard(jwt as unknown as JwtService, auth as unknown as AuthService, { getAllAndOverride: vi.fn(() => false) } as unknown as Reflector);

    await expect(guard.canActivate(context({
      headers: { authorization: 'Bearer token' },
    }))).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects requests without a bearer authorization header', async () => {
    const jwt = { verifyAsync: vi.fn() };
    const auth = {
      getUser: vi.fn(),
      assertAccessSession: vi.fn(),
    };
    const guard = new JwtAuthGuard(jwt as unknown as JwtService, auth as unknown as AuthService, { getAllAndOverride: vi.fn(() => false) } as unknown as Reflector);

    await expect(guard.canActivate(context({ headers: {} })))
      .rejects.toBeInstanceOf(UnauthorizedException);

    expect(jwt.verifyAsync).not.toHaveBeenCalled();
  });
});
