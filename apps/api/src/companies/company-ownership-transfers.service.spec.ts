import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { auditLogs, companyInvitations, companyMembers, companyOwnershipTransfers, notifications } from '../database/schema.js';
import type { KarbanDatabase } from '../database/database.module.js';
import { CompanyOwnershipTransfersService } from './company-ownership-transfers.service.js';

function query(rows: unknown[]) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  builder.where = vi.fn(() => builder);
  builder.orderBy = vi.fn(() => builder);
  builder.for = vi.fn(() => builder);
  builder.limit = vi.fn(async () => rows);
  return builder;
}

function createHarness(options: {
  txSelectRows?: unknown[][];
  dbSelectRows?: unknown[][];
  transferReturning?: unknown[];
  updateReturning?: Map<unknown, unknown[][]>;
  sendEmail?: ReturnType<typeof vi.fn>;
} = {}) {
  const txSelectRows = [...(options.txSelectRows ?? [])];
  const dbSelectRows = [...(options.dbSelectRows ?? [])];
  const insertCalls: Array<{ table: unknown; values: unknown }> = [];
  const updateCalls: Array<{ table: unknown; values: unknown }> = [];
  const txSelect = vi.fn(() => ({ from: vi.fn(() => query(txSelectRows.shift() ?? [])) }));
  const dbSelect = vi.fn(() => ({ from: vi.fn(() => query(dbSelectRows.shift() ?? [])) }));
  const txInsert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      insertCalls.push({ table, values });
      return Object.assign(Promise.resolve(undefined), {
        returning: vi.fn(async () => table === companyOwnershipTransfers ? options.transferReturning ?? [] : []),
      });
    }),
  }));
  const txUpdate = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updateCalls.push({ table, values });
      return {
        where: vi.fn(() => Object.assign(Promise.resolve(undefined), {
          returning: vi.fn(async () => options.updateReturning?.get(table)?.shift() ?? []),
        })),
      };
    }),
  }));
  const tx = { select: txSelect, insert: txInsert, update: txUpdate };
  const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx));
  const db = {
    select: dbSelect,
    transaction,
  } as unknown as KarbanDatabase;
  const auth = { verifySensitiveActionProof: vi.fn(async () => undefined) };
  const email = { sendCompanyOwnershipTransfer: options.sendEmail ?? vi.fn(async () => undefined) };
  return {
    service: new CompanyOwnershipTransfersService(db, auth as never, email as never),
    transaction, txSelect, dbSelect, auth, email, insertCalls, updateCalls,
  };
}

describe('CompanyOwnershipTransfersService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires fresh owner proof and emails a hash-only one-time transfer token', async () => {
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const proof = { password: 'ValidPassword123', code: '123456' };
    const harness = createHarness({
      dbSelectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ memberRole: 'recruiter' }],
      ],
      txSelectRows: [
        [{ role: 'employer' }],
        [{ id: 'target-1', email: 'target@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [{ role: 'employer' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [],
        [
          { userId: 'owner-1', memberRole: 'owner' },
          { userId: 'target-1', memberRole: 'recruiter' },
        ],
        [{ name: 'Acme' }],
      ],
      transferReturning: [{
        id: 'transfer-1',
        companyId: 'company-1',
        targetEmail: 'target@example.test',
        formerOwnerRole: 'viewer',
        expiresAt,
      }],
    });

    const result = await harness.service.create('owner-1', 'target-1', 'viewer', proof);

    expect(result).toEqual({
      id: 'transfer-1',
      targetEmail: 'target@example.test',
      formerOwnerRole: 'viewer',
      status: 'pending',
      expiresAt,
    });
    expect(harness.auth.verifySensitiveActionProof).toHaveBeenCalledOnce();
    expect(harness.auth.verifySensitiveActionProof).toHaveBeenCalledWith(
      expect.anything(), 'owner-1', proof, expect.any(Date),
    );
    const stored = harness.insertCalls.find((entry) => entry.table === companyOwnershipTransfers)?.values as {
      tokenHash: string;
      targetEmail: string;
    };
    expect(stored.targetEmail).toBe('target@example.test');
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    const mail = vi.mocked(harness.email.sendCompanyOwnershipTransfer).mock.calls[0];
    expect(mail?.[0]).toBe('target@example.test');
    const rawToken = mail?.[1] as string;
    expect(rawToken).toHaveLength(43);
    expect(stored.tokenHash).toBe(createHash('sha256').update(rawToken, 'utf8').digest('hex'));
    expect(result).not.toHaveProperty('token');
    expect(harness.insertCalls.some((entry) => entry.table === auditLogs)).toBe(true);
  });

  it('does not create a transfer for an unverified or inactive target account', async () => {
    const harness = createHarness({
      dbSelectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ memberRole: 'recruiter' }],
      ],
      txSelectRows: [
        [{ role: 'employer' }],
        [{
        id: 'target-1',
        email: 'target@example.test',
        status: 'active',
        emailVerifiedAt: null,
      }],
        [{ role: 'employer' }],
      ],
    });

    await expect(harness.service.create('owner-1', 'target-1', 'recruiter', {
      password: 'ValidPassword123',
      code: '123456',
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insertCalls).toHaveLength(0);
    expect(harness.email.sendCompanyOwnershipTransfer).not.toHaveBeenCalled();
  });

  it('fails closed when historical company data has multiple owners', async () => {
    const harness = createHarness({
      dbSelectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ memberRole: 'recruiter' }],
      ],
      txSelectRows: [
        [{ role: 'employer' }],
        [{ id: 'target-1', email: 'target@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [{ role: 'employer' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [],
        [
          { userId: 'owner-1', memberRole: 'owner' },
          { userId: 'legacy-owner', memberRole: 'owner' },
          { userId: 'target-1', memberRole: 'recruiter' },
        ],
      ],
    });

    await expect(harness.service.create('owner-1', 'target-1', 'recruiter', {
      password: 'ValidPassword123',
      code: '123456',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(harness.insertCalls).toHaveLength(0);
  });

  it('allows the current owner to revoke a pending transfer and audits the action', async () => {
    const harness = createHarness({
      txSelectRows: [
        [{ id: 'owner-1', status: 'active' }],
        [{ id: 'transfer-1', companyId: 'company-1', status: 'pending', expiresAt: new Date(Date.now() + 60_000) }],
        [{ userId: 'owner-1', memberRole: 'owner' }, { userId: 'target-1', memberRole: 'recruiter' }],
      ],
    });

    await expect(harness.service.revoke('owner-1', 'transfer-1')).resolves.toEqual({
      id: 'transfer-1', status: 'revoked',
    });
    expect(harness.updateCalls.some((call) =>
      call.table === companyOwnershipTransfers
      && (call.values as { status?: string }).status === 'revoked',
    )).toBe(true);
    expect(harness.insertCalls.some((entry) => entry.table === auditLogs)).toBe(true);
  });

  it('marks a stale transfer expired instead of revoking it', async () => {
    const harness = createHarness({
      txSelectRows: [
        [{ id: 'owner-1', status: 'active' }],
        [{ id: 'transfer-1', companyId: 'company-1', status: 'pending', expiresAt: new Date(Date.now() - 1_000) }],
      ],
    });

    await expect(harness.service.revoke('owner-1', 'transfer-1')).resolves.toEqual({
      id: 'transfer-1', status: 'expired',
    });
    expect(harness.updateCalls.some((call) =>
      call.table === companyOwnershipTransfers
      && (call.values as { status?: string }).status === 'expired',
    )).toBe(true);
  });

  it('accepts a transfer atomically, demotes the old owner, promotes the target, and revokes pending invitations', async () => {
    const harness = createHarness({
      dbSelectRows: [[{
        id: 'transfer-1',
        fromOwnerUserId: 'owner-1',
        toUserId: 'target-1',
      }]],
      txSelectRows: [
        [{ id: 'owner-1', status: 'active' }],
        [{ id: 'target-1', email: 'target@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [{
          id: 'transfer-1',
          companyId: 'company-1',
          fromOwnerUserId: 'owner-1',
          toUserId: 'target-1',
          targetEmail: 'target@example.test',
          formerOwnerRole: 'recruiter',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
        }],
        [{ role: 'employer' }],
        [{ role: 'employer' }],
        [
          { userId: 'owner-1', memberRole: 'owner' },
          { userId: 'target-1', memberRole: 'viewer' },
        ],
      ],
      updateReturning: new Map([
        [companyMembers, [[{ userId: 'owner-1' }], [{ userId: 'target-1' }]]],
        [companyInvitations, [[{ id: 'invite-1' }]]],
      ]),
    });

    await expect(harness.service.accept('target-1', 'T'.repeat(43))).resolves.toEqual({
      companyId: 'company-1',
      status: 'accepted',
      formerOwnerRole: 'recruiter',
    });

    const membershipUpdates = harness.updateCalls.filter((call) => call.table === companyMembers);
    expect(membershipUpdates[0]?.values).toEqual({ memberRole: 'recruiter' });
    expect(membershipUpdates[1]?.values).toEqual({ memberRole: 'owner' });
    expect(harness.updateCalls.some((call) =>
      call.table === companyInvitations
      && (call.values as { status?: string }).status === 'revoked',
    )).toBe(true);
    expect(harness.insertCalls).toContainEqual({
      table: notifications,
      values: expect.arrayContaining([
        expect.objectContaining({ userId: 'owner-1', type: 'company_ownership_transferred' }),
        expect.objectContaining({ userId: 'target-1', type: 'company_ownership_received' }),
      ]),
    });
    expect(harness.insertCalls.some((entry) => entry.table === auditLogs)).toBe(true);
  });

  it('expires a transfer without changing company membership', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ id: 'transfer-1', fromOwnerUserId: 'owner-1', toUserId: 'target-1' }]],
      txSelectRows: [
        [{ id: 'owner-1', status: 'active' }],
        [{ id: 'target-1', email: 'target@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [{
          id: 'transfer-1',
          companyId: 'company-1',
          fromOwnerUserId: 'owner-1',
          toUserId: 'target-1',
          targetEmail: 'target@example.test',
          formerOwnerRole: 'viewer',
          status: 'pending',
          expiresAt: new Date(Date.now() - 1_000),
        }],
      ],
    });

    await expect(harness.service.accept('target-1', 'T'.repeat(43)))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.updateCalls.some((call) =>
      call.table === companyOwnershipTransfers
      && (call.values as { status?: string }).status === 'expired',
    )).toBe(true);
    expect(harness.updateCalls.some((call) => call.table === companyMembers)).toBe(false);
  });

  it('rejects an invalid target account attempting to accept another member’s transfer', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ id: 'transfer-1', fromOwnerUserId: 'owner-1', toUserId: 'target-1' }]],
      txSelectRows: [
        [{ id: 'owner-1', status: 'active' }],
        [{ id: 'other-user', email: 'other@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [{
          id: 'transfer-1',
          companyId: 'company-1',
          fromOwnerUserId: 'owner-1',
          toUserId: 'target-1',
          targetEmail: 'target@example.test',
          formerOwnerRole: 'viewer',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
        }],
      ],
    });

    await expect(harness.service.accept('other-user', 'T'.repeat(43)))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.updateCalls).toHaveLength(0);
  });

  it('marks the transfer delivery_failed when the target email cannot be sent', async () => {
    const harness = createHarness({
      dbSelectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ memberRole: 'recruiter' }],
      ],
      txSelectRows: [
        [{ role: 'employer' }],
        [{ id: 'target-1', email: 'target@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [{ role: 'employer' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [],
        [
          { userId: 'owner-1', memberRole: 'owner' },
          { userId: 'target-1', memberRole: 'recruiter' },
        ],
        [{ name: 'Acme' }],
      ],
      transferReturning: [{
        id: 'transfer-1',
        companyId: 'company-1',
        targetEmail: 'target@example.test',
        formerOwnerRole: 'recruiter',
        expiresAt: new Date(Date.now() + 60_000),
      }],
      sendEmail: vi.fn(async () => { throw new Error('smtp failed'); }),
    });

    await expect(harness.service.create('owner-1', 'target-1', 'recruiter', {
      password: 'ValidPassword123',
      code: '123456',
    })).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(harness.updateCalls.some((call) =>
      call.table === companyOwnershipTransfers
      && (call.values as { status?: string }).status === 'delivery_failed',
    )).toBe(true);
  });
});
