import { ForbiddenException } from '@nestjs/common';

export const COMPANY_MEMBER_ROLES = ['owner', 'recruiter', 'viewer'] as const;
export type CompanyMemberRole = typeof COMPANY_MEMBER_ROLES[number];

export type CompanyPermission =
  | 'read_jobs'
  | 'read_dashboard'
  | 'read_applicants'
  | 'manage_hiring'
  | 'manage_company'
  | 'manage_company_documents'
  | 'manage_members'
  | 'appeal_company';

const rolePermissions: Record<CompanyMemberRole, readonly CompanyPermission[]> = {
  owner: [
    'read_jobs', 'read_dashboard', 'read_applicants', 'manage_hiring',
    'manage_company', 'manage_company_documents', 'manage_members', 'appeal_company',
  ],
  recruiter: ['read_jobs', 'read_dashboard', 'read_applicants', 'manage_hiring'],
  viewer: ['read_jobs', 'read_dashboard'],
};

export function hasCompanyPermission(role: string, permission: CompanyPermission): boolean {
  return COMPANY_MEMBER_ROLES.includes(role as CompanyMemberRole)
    && rolePermissions[role as CompanyMemberRole].includes(permission);
}

export function assertCompanyPermission(
  role: string,
  permission: CompanyPermission,
  message = 'برای انجام این عملیات در شرکت مجوز کافی ندارید.',
): asserts role is CompanyMemberRole {
  if (!hasCompanyPermission(role, permission)) throw new ForbiddenException(message);
}

export function isHiringMemberRole(role: string): boolean {
  return hasCompanyPermission(role, 'manage_hiring');
}
