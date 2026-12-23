import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AppRole } from './roles.decorator.js';

export interface AuthenticatedUser {
  id: string;
  role: AppRole;
  roles: AppRole[];
  email?: string;
  status?: 'active' | 'suspended' | 'deletion_pending';
  sessionId?: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context.switchToHttp().getRequest<Request & { user: AuthenticatedUser }>();
    return request.user;
  },
);
