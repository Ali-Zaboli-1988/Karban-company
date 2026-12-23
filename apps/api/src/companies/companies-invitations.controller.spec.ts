import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { ROLES_KEY } from '../auth/roles.decorator.js';
import { CompaniesController } from './companies.controller.js';
import { CompanyInvitationsService } from './company-invitations.service.js';
import { CompanyMembersService } from './company-members.service.js';
import { CompanyOwnershipTransfersService } from './company-ownership-transfers.service.js';

function metadataFor(method: string, key: string): unknown {
  const handler = (CompaniesController.prototype as unknown as Record<string, unknown>)[method];
  if (typeof handler !== 'function') throw new Error(`Missing company controller method: ${method}`);
  return Reflect.getMetadata(key, handler);
}

describe('CompaniesController company invitations', () => {
  it('protects every invitation endpoint with employer JWT authorization', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CompaniesController)).toEqual([JwtAuthGuard, RolesGuard]);
    expect(Reflect.getMetadata(ROLES_KEY, CompaniesController)).toEqual(['employer']);
  });

  it('applies strict throttles to create, revoke, and accept endpoints', () => {
    expect(metadataFor('createInvitation', 'THROTTLER:LIMITdefault')).toBe(3);
    expect(metadataFor('createInvitation', 'THROTTLER:TTLdefault')).toBe(60_000);
    expect(metadataFor('revokeInvitation', 'THROTTLER:LIMITdefault')).toBe(10);
    expect(metadataFor('acceptInvitation', 'THROTTLER:LIMITdefault')).toBe(5);
    expect(metadataFor('removeMember', 'THROTTLER:LIMITdefault')).toBe(5);
    expect(metadataFor('createOwnershipTransfer', 'THROTTLER:LIMITdefault')).toBe(2);
    expect(metadataFor('revokeOwnershipTransfer', 'THROTTLER:LIMITdefault')).toBe(5);
    expect(metadataFor('acceptOwnershipTransfer', 'THROTTLER:LIMITdefault')).toBe(5);
  });

  it('delegates invitation actions using only the authenticated user identity and validated input', async () => {
    const list = vi.fn(async () => []);
    const create = vi.fn(async () => ({ id: 'invitation-1' }));
    const revoke = vi.fn(async () => ({ id: 'invitation-1', status: 'revoked' }));
    const accept = vi.fn(async () => ({ companyId: 'company-1', memberRole: 'viewer' }));
    const listMembers = vi.fn(async () => []);
    const removeMember = vi.fn(async () => ({ userId: 'member-1', status: 'removed' }));
    const invitations = { list, create, revoke, accept } as unknown as CompanyInvitationsService;
    const members = { list: listMembers, remove: removeMember } as unknown as CompanyMembersService;
    const listTransfers = vi.fn(async () => []);
    const createTransfer = vi.fn(async () => ({ id: 'transfer-1' }));
    const revokeTransfer = vi.fn(async () => ({ id: 'transfer-1', status: 'revoked' }));
    const acceptTransfer = vi.fn(async () => ({ status: 'accepted' }));
    const ownershipTransfers = { list: listTransfers, create: createTransfer, revoke: revokeTransfer, accept: acceptTransfer } as unknown as CompanyOwnershipTransfersService;
    const controller = new CompaniesController({} as never, {} as never, invitations, members, ownershipTransfers);
    const user = { id: 'owner-1' } as never;

    await expect(controller.listInvitations(user)).resolves.toEqual([]);
    await expect(controller.createInvitation(user, {
      email: 'person@example.test',
      memberRole: 'viewer',
    })).resolves.toEqual({ id: 'invitation-1' });
    await expect(controller.revokeInvitation(user, '11111111-1111-4111-8111-111111111111'))
      .resolves.toEqual({ id: 'invitation-1', status: 'revoked' });
    await expect(controller.acceptInvitation(user, { token: 'x'.repeat(43) }))
      .resolves.toEqual({ companyId: 'company-1', memberRole: 'viewer' });
    await expect(controller.listMembers(user)).resolves.toEqual([]);
    await expect(controller.removeMember(user, '22222222-2222-4222-8222-222222222222'))
      .resolves.toEqual({ userId: 'member-1', status: 'removed' });
    await expect(controller.listOwnershipTransfers(user)).resolves.toEqual([]);
    const transferProof = {
      targetUserId: '33333333-3333-4333-8333-333333333333',
      formerOwnerRole: 'recruiter' as const,
      password: 'ValidPassword123',
      code: '123456',
    };
    await expect(controller.createOwnershipTransfer(user, transferProof)).resolves.toEqual({ id: 'transfer-1' });
    await expect(controller.revokeOwnershipTransfer(user, '44444444-4444-4444-8444-444444444444'))
      .resolves.toEqual({ id: 'transfer-1', status: 'revoked' });
    await expect(controller.acceptOwnershipTransfer(user, { token: 'x'.repeat(43) }))
      .resolves.toEqual({ status: 'accepted' });

    expect(list).toHaveBeenCalledWith('owner-1');
    expect(create).toHaveBeenCalledWith('owner-1', 'person@example.test', 'viewer');
    expect(revoke).toHaveBeenCalledWith('owner-1', '11111111-1111-4111-8111-111111111111');
    expect(accept).toHaveBeenCalledWith('owner-1', 'x'.repeat(43));
    expect(listMembers).toHaveBeenCalledWith('owner-1');
    expect(removeMember).toHaveBeenCalledWith('owner-1', '22222222-2222-4222-8222-222222222222');
    expect(listTransfers).toHaveBeenCalledWith('owner-1');
    expect(createTransfer).toHaveBeenCalledWith('owner-1', transferProof.targetUserId, 'recruiter', transferProof);
    expect(revokeTransfer).toHaveBeenCalledWith('owner-1', '44444444-4444-4444-8444-444444444444');
    expect(acceptTransfer).toHaveBeenCalledWith('owner-1', 'x'.repeat(43));
  });
});
