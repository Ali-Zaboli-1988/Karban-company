import { describe, expect, it, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { RolesGuard } from './roles.guard.js';

function createContext(user: {
  id: string;
  role: 'candidate' | 'employer' | 'admin' | 'support';
  roles: Array<'candidate' | 'employer' | 'admin' | 'support'>;
}) {
  return {
    getHandler: vi.fn(),
    getClass: vi.fn(),
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard with multi-role accounts', () => {
  it('allows an endpoint when the session active role matches the required role', () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(['employer']) };
    const guard = new RolesGuard(reflector as never);

    expect(guard.canActivate(createContext({
      id: 'user-1',
      role: 'employer',
      roles: ['candidate', 'employer'],
    }))).toBe(true);
  });

  it('does not allow using a second assigned role until the session switches to it', () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(['employer']) };
    const guard = new RolesGuard(reflector as never);

    expect(guard.canActivate(createContext({
      id: 'user-1',
      role: 'candidate',
      roles: ['candidate', 'employer'],
    }))).toBe(false);
  });

  it('allows support staff only when the endpoint explicitly permits the support role', () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(['admin', 'support']) };
    const guard = new RolesGuard(reflector as never);

    expect(guard.canActivate(createContext({
      id: 'support-1',
      role: 'support',
      roles: ['support'],
    }))).toBe(true);
  });

  it('does not allow support staff to use admin-only endpoints', () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(['admin']) };
    const guard = new RolesGuard(reflector as never);

    expect(guard.canActivate(createContext({
      id: 'support-1',
      role: 'support',
      roles: ['support'],
    }))).toBe(false);
  });

  it('rejects an active role that is not present in the account role set', () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(['candidate']) };
    const guard = new RolesGuard(reflector as never);

    expect(guard.canActivate(createContext({
      id: 'user-1',
      role: 'candidate',
      roles: ['employer'],
    }))).toBe(false);
  });
});
