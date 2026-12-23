import { AdminController } from './admin.controller.js';
import { SupportAdminController } from '../support/support-admin.controller.js';

function rolesFor(controller: object, method: string): string[] | undefined {
  const handler = (controller as Record<string, unknown>)[method];
  if (typeof handler !== 'function') throw new Error(`Missing controller method: ${method}`);
  return Reflect.getMetadata('karban:roles', handler) as string[] | undefined;
}

describe('AdminController role boundaries', () => {
  it('keeps administrative operations restricted to admin', () => {
    expect(Reflect.getMetadata('karban:roles', AdminController)).toEqual(['admin']);
    expect(rolesFor(AdminController.prototype, 'overview')).toBeUndefined();
    expect(rolesFor(AdminController.prototype, 'pendingJobs')).toBeUndefined();
    expect(rolesFor(AdminController.prototype, 'candidates')).toBeUndefined();
    expect(rolesFor(AdminController.prototype, 'candidateProfile')).toBeUndefined();
    expect(rolesFor(AdminController.prototype, 'updateCandidateProfile')).toBeUndefined();
    expect(rolesFor(AdminController.prototype, 'pendingCompanies')).toBeUndefined();
    expect(rolesFor(AdminController.prototype, 'reports')).toBeUndefined();
  });

  it('exposes the support queue only to admin and support roles', () => {
    expect(Reflect.getMetadata('karban:roles', SupportAdminController)).toEqual(['admin', 'support']);
    expect(rolesFor(SupportAdminController.prototype, 'listQueue')).toBeUndefined();
    expect(rolesFor(SupportAdminController.prototype, 'claim')).toBeUndefined();
    expect(rolesFor(SupportAdminController.prototype, 'reply')).toBeUndefined();
  });
});
