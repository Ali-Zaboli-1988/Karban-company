import type { ExecutionContext } from '@nestjs/common';
import { ForbiddenException } from '@nestjs/common';
import { RefreshCookieCsrfGuard } from './refresh-cookie-csrf.guard.js';

function contextWithOrigin(origin: string | undefined): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers: { origin } }) }),
  } as unknown as ExecutionContext;
}

describe('RefreshCookieCsrfGuard', () => {
  const originalWebOrigin = process.env.WEB_ORIGIN;
  const guard = new RefreshCookieCsrfGuard();

  afterEach(() => {
    if (originalWebOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = originalWebOrigin;
  });

  it('allows an exact configured origin', () => {
    process.env.WEB_ORIGIN = 'https://karban.example,https://www.karban.example';
    expect(guard.canActivate(contextWithOrigin('https://www.karban.example'))).toBe(true);
  });

  it('rejects a missing Origin header', () => {
    process.env.WEB_ORIGIN = 'https://karban.example';
    expect(() => guard.canActivate(contextWithOrigin(undefined))).toThrow(ForbiddenException);
  });

  it('rejects null and unlisted origins, including sibling subdomains', () => {
    process.env.WEB_ORIGIN = 'https://karban.example';
    expect(() => guard.canActivate(contextWithOrigin('null'))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(contextWithOrigin('https://evil.karban.example'))).toThrow(ForbiddenException);
  });

  it('rejects malformed configured entries and non-canonical request origins', () => {
    process.env.WEB_ORIGIN = 'https://karban.example/path';
    expect(() => guard.canActivate(contextWithOrigin('https://karban.example'))).toThrow(ForbiddenException);
    process.env.WEB_ORIGIN = 'https://karban.example';
    expect(() => guard.canActivate(contextWithOrigin('https://karban.example/'))).toThrow(ForbiddenException);
  });
});
