import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { Request } from 'express';

function configuredOrigins(): Set<string> {
  const configured = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
  const origins = configured.split(',').map((value) => value.trim());
  const allowed = new Set<string>();

  for (const origin of origins) {
    if (!origin) continue;
    try {
      const parsed = new URL(origin);
      if (parsed.origin === origin && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
        allowed.add(origin);
      }
    } catch {
      // Invalid entries fail closed and are rejected by production environment validation.
    }
  }

  return allowed;
}

@Injectable()
export class RefreshCookieCsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const origin = request.headers.origin;

    if (typeof origin !== 'string' || origin === 'null' || !configuredOrigins().has(origin)) {
      throw new ForbiddenException('مبدأ درخواست مجاز نیست.');
    }

    return true;
  }
}
