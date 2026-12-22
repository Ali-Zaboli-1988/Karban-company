import { AdminController } from './admin.controller.js';

function rolesFor(method: string): string[] | undefined {
  const handler = (AdminController.prototype as unknown as Record<string, unknown>)[method];
  if (typeof handler !== 'function') throw new Error(`Missing admin controller method: ${method}`);
  return Reflect.getMetadata('karban:roles', handler) as string[] | undefined;
}

describe('AdminController role boundaries', () => {
  it('keeps the controller default restricted to admin', () => {
    expect(Reflect.getMetadata('karban:roles', AdminController)).toEqual(['admin']);
  });

  it('allows support staff to access only ticket queue and ticket status actions', () => {
    expect(rolesFor('supportTickets')).toEqual(['admin', 'support']);
    expect(rolesFor('updateSupportTicket')).toEqual(['admin', 'support']);
    expect(rolesFor('overview')).toBeUndefined();
    expect(rolesFor('pendingJobs')).toBeUndefined();
    expect(rolesFor('pendingCompanies')).toBeUndefined();
    expect(rolesFor('reports')).toBeUndefined();
    expect(rolesFor('reviewCompany')).toBeUndefined();
  });
});
