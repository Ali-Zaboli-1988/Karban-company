import { SetMetadata } from '@nestjs/common';

export type AppRole = 'candidate' | 'employer' | 'admin' | 'support';
export const ROLES_KEY = 'karban:roles';
export const Roles = (...roles: AppRole[]) => SetMetadata(ROLES_KEY, roles);
