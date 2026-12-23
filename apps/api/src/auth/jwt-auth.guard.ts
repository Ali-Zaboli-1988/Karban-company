import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_SUSPENDED_KEY } from './allow-suspended.decorator.js';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import type { AuthenticatedUser } from './current-user.decorator.js';
import type { AppRole } from './roles.decorator.js';

interface AccessPayload {
  sub: string;
  role: AppRole;
  sid: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) throw new UnauthorizedException();

    try {
      const payload = await this.jwt.verifyAsync<AccessPayload>(authorization.slice(7), {
        issuer: 'karban-api',
        audience: 'karban-web',
      });
      if (
        typeof payload.sub !== 'string' || payload.sub.length === 0 ||
        typeof payload.role !== 'string' || payload.role.length === 0 ||
        typeof payload.sid !== 'string' || payload.sid.length === 0
      ) {
        throw new Error('Invalid access claims');
      }

      const allowSuspended = this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED_KEY, [context.getHandler(), context.getClass()]) ?? false;
      const currentUser = allowSuspended
        ? await this.auth.getUser(payload.sub, payload.role, true)
        : await this.auth.getUser(payload.sub, payload.role);
      await this.auth.assertAccessSession(payload.sub, payload.sid, payload.role);

      request.user = {
        id: currentUser.id,
        role: payload.role,
        roles: currentUser.roles,
        sessionId: payload.sid,
      };
      return true;
    } catch {
      throw new UnauthorizedException('نشست معتبر نیست یا منقضی شده است.');
    }
  }
}
