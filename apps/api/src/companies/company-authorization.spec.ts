import { describe, expect, it } from 'vitest';
import { assertCompanyPermission, hasCompanyPermission, isHiringMemberRole } from './company-authorization.js';
import { ForbiddenException } from '@nestjs/common';

describe('company authorization policy', () => {
  it('grants owner the complete permission set', () => {
    for (const permission of ['read_jobs', 'read_dashboard', 'read_applicants', 'manage_hiring', 'manage_company', 'manage_company_documents', 'manage_members', 'appeal_company'] as const) {
      expect(hasCompanyPermission('owner', permission)).toBe(true);
    }
  });

  it('limits recruiter to hiring operations', () => {
    expect(hasCompanyPermission('recruiter', 'read_applicants')).toBe(true);
    expect(hasCompanyPermission('recruiter', 'manage_hiring')).toBe(true);
    expect(hasCompanyPermission('recruiter', 'manage_company')).toBe(false);
    expect(hasCompanyPermission('recruiter', 'manage_company_documents')).toBe(false);
    expect(hasCompanyPermission('recruiter', 'manage_members')).toBe(false);
    expect(hasCompanyPermission('recruiter', 'appeal_company')).toBe(false);
  });

  it('limits viewer to job and aggregate dashboard reads', () => {
    expect(hasCompanyPermission('viewer', 'read_jobs')).toBe(true);
    expect(hasCompanyPermission('viewer', 'read_dashboard')).toBe(true);
    expect(hasCompanyPermission('viewer', 'read_applicants')).toBe(false);
    expect(hasCompanyPermission('viewer', 'manage_hiring')).toBe(false);
  });

  it('fails closed for legacy or unknown role values', () => {
    for (const role of ['member', 'admin', '', 'OWNER']) {
      expect(hasCompanyPermission(role, 'read_jobs')).toBe(false);
      expect(() => assertCompanyPermission(role, 'read_jobs')).toThrow(ForbiddenException);
    }
    expect(isHiringMemberRole('owner')).toBe(true);
    expect(isHiringMemberRole('recruiter')).toBe(true);
    expect(isHiringMemberRole('viewer')).toBe(false);
  });
});
