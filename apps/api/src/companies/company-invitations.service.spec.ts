import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { auditLogs, companyInvitations, companyMembers } from '../database/schema.js';
import type { KarbanDatabase } from '../database/database.module.js';
import { CompanyInvitationsService } from './company-invitations.service.js';

function query(rows: unknown[]) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  builder.innerJoin = vi.fn(() => builder);
  builder.where = vi.fn(() => builder);
  builder.for = vi.fn(() => builder);
  builder.orderBy = vi.fn(() => builder);
  builder.limit = vi.fn(async () => rows);
  return builder;
}

function createHarness(options: {
  selectRows?: unknown[][];
  invitationReturning?: unknown[];
  sendCompanyInvitation?: ReturnType<typeof vi.fn>;
} = {}) {
  const selectRows = [...(options.selectRows ?? [])];
  const insertValues: Array<{ table: unknown; value: unknown }> = [];
  const updateValues: Array<{ table: unknown; value: unknown }> = [];
  const updateWhere = vi.fn(async () => []);
  const tx = {
    select: vi.fn(() => ({
      from: vi.fn(() => query(selectRows.shift() ?? [])),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((value: unknown) => {
        updateValues.push({ table, value });
        return { where: updateWhere };
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((value: unknown) => {
        insertValues.push({ table, value });
        return Object.assign(Promise.resolve(undefined), {
          returning: vi.fn(async () => options.invitationReturning ?? []),
        });
      }),
    })),
  };
  const db = {
    transaction: vi.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
    select: tx.select,
    update: tx.update,
    insert: tx.insert,
  } as unknown as KarbanDatabase;
  const email = {
    sendCompanyInvitation: options.sendCompanyInvitation ?? vi.fn(async () => undefined),
  };
  const service = new CompanyInvitationsService(db, email as never);
  return { service, db, tx, email, insertValues, updateValues, updateWhere };
}

describe('CompanyInvitationsService', () => {
  beforeEach(() => vi.clearAllMocks());

  it('rejects non-owners before creating or sending an invitation', async () => {
    const harness = createHarness({
      selectRows: [[{ companyId: 'company-1', memberRole: 'recruiter', companyName: 'Acme' }]],
    });

    await expect(harness.service.create('recruiter-1', 'new@company.test', 'viewer'))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insertValues).toHaveLength(0);
    expect(harness.email.sendCompanyInvitation).not.toHaveBeenCalled();
  });

  it('stores only a SHA-256 token hash and emails the one-time raw token', async () => {
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner', companyName: 'Acme' }],
        [],
      ],
      invitationReturning: [{
        id: 'invitation-1',
        companyId: 'company-1',
        email: 'person@example.test',
        memberRole: 'viewer',
        expiresAt,
      }],
    });

    const result = await harness.service.create('owner-1', ' Person@Example.Test ', 'viewer');

    expect(result).toEqual({
      id: 'invitation-1',
      email: 'person@example.test',
      memberRole: 'viewer',
      status: 'pending',
      expiresAt,
    });
    const stored = harness.insertValues.find((entry) => entry.table === companyInvitations)?.value as {
      tokenHash: string;
      email: string;
      memberRole: string;
    };
    expect(stored.email).toBe('person@example.test');
    expect(stored.memberRole).toBe('viewer');
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    const mail = vi.mocked(harness.email.sendCompanyInvitation).mock.calls[0];
    expect(mail).toBeDefined();
    const rawToken = mail?.[1] as string;
    expect(rawToken).toHaveLength(43);
    expect(stored.tokenHash).toBe(createHash('sha256').update(rawToken, 'utf8').digest('hex'));
    expect(result).not.toHaveProperty('token');
    expect(harness.insertValues.some((entry) => entry.table === auditLogs)).toBe(true);
  });

  it('does not invite an account that is already a member of a company', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner', companyName: 'Acme' }],
        [{ id: 'existing-user' }],
        [{ userId: 'existing-user' }],
      ],
    });

    await expect(harness.service.create('owner-1', 'member@example.test', 'viewer'))
      .rejects.toBeInstanceOf(ConflictException);
    expect(harness.insertValues).toHaveLength(0);
    expect(harness.email.sendCompanyInvitation).not.toHaveBeenCalled();
  });

  it('marks an invitation delivery_failed when SMTP delivery fails', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner', companyName: 'Acme' }],
        [],
      ],
      invitationReturning: [{
        id: 'invitation-1',
        companyId: 'company-1',
        email: 'person@example.test',
        memberRole: 'recruiter',
        expiresAt: new Date(Date.now() + 60_000),
      }],
      sendCompanyInvitation: vi.fn(async () => { throw new Error('smtp unavailable'); }),
    });

    await expect(harness.service.create('owner-1', 'person@example.test', 'recruiter'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(harness.updateValues.some((entry) =>
      entry.table === companyInvitations
      && (entry.value as { status?: string }).status === 'delivery_failed',
    )).toBe(true);
  });

  it('requires a verified active employer account with the exact invited email before acceptance', async () => {
    const harness = createHarness({
      selectRows: [
        [{
          id: 'invitation-1',
          companyId: 'company-1',
          email: 'invited@example.test',
          memberRole: 'recruiter',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
        }],
        [{
          email: 'different@example.test',
          status: 'active',
          emailVerifiedAt: new Date(),
        }],
        [{ role: 'employer' }],
      ],
    });

    await expect(harness.service.accept('user-1', 'A'.repeat(43)))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insertValues.some((entry) => entry.table === companyMembers)).toBe(false);
  });

  it('accepts an invitation for an active verified employer role and records membership atomically', async () => {
    const harness = createHarness({
      selectRows: [
        [{
          id: 'invitation-1',
          companyId: 'company-1',
          email: 'person@example.test',
          memberRole: 'recruiter',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
        }],
        [{
          email: 'person@example.test',
          status: 'active',
          emailVerifiedAt: new Date(),
        }],
        [{ role: 'employer' }],
      ],
    });

    await expect(harness.service.accept('user-1', 'A'.repeat(43))).resolves.toEqual({
      companyId: 'company-1',
      memberRole: 'recruiter',
    });
    expect(harness.insertValues).toContainEqual({
      table: companyMembers,
      value: { companyId: 'company-1', userId: 'user-1', memberRole: 'recruiter' },
    });
    expect(harness.updateValues.some((entry) =>
      entry.table === companyInvitations
      && (entry.value as { status?: string }).status === 'accepted',
    )).toBe(true);
    expect(harness.insertValues.some((entry) => entry.table === auditLogs)).toBe(true);
  });

  it('expires a stale invitation and does not create a membership', async () => {
    const harness = createHarness({
      selectRows: [[{
        id: 'invitation-1',
        companyId: 'company-1',
        email: 'person@example.test',
        memberRole: 'viewer',
        status: 'pending',
        expiresAt: new Date(Date.now() - 1_000),
      }]],
    });

    await expect(harness.service.accept('user-1', 'A'.repeat(43)))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.updateValues.some((entry) =>
      entry.table === companyInvitations
      && (entry.value as { status?: string }).status === 'expired',
    )).toBe(true);
    expect(harness.insertValues.some((entry) => entry.table === companyMembers)).toBe(false);
  });

  it('does not allow recruiters to list or revoke company invitations', async () => {
    const listHarness = createHarness({
      selectRows: [[{ companyId: 'company-1', memberRole: 'recruiter' }]],
    });
    await expect(listHarness.service.list('recruiter-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(listHarness.tx.select).toHaveBeenCalledOnce();

    const revokeHarness = createHarness({
      selectRows: [[{ companyId: 'company-1', memberRole: 'recruiter' }]],
    });
    await expect(revokeHarness.service.revoke('recruiter-1', 'invitation-1'))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(revokeHarness.tx.select).toHaveBeenCalledOnce();
    expect(revokeHarness.updateValues).toHaveLength(0);
  });

  it('allows an owner to revoke a pending invitation and writes an audit event', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ id: 'invitation-1', status: 'pending', expiresAt: new Date(Date.now() + 60_000) }],
      ],
    });

    await expect(harness.service.revoke('owner-1', 'invitation-1')).resolves.toEqual({
      id: 'invitation-1', status: 'revoked',
    });
    expect(harness.updateValues).toContainEqual({
      table: companyInvitations,
      value: expect.objectContaining({ status: 'revoked', revokedAt: expect.any(Date) }),
    });
    expect(harness.insertValues.some((entry) => entry.table === auditLogs)).toBe(true);
  });

  it('rejects an account that does not have the employer role membership', async () => {
    const harness = createHarness({
      selectRows: [
        [{
          id: 'invitation-1',
          companyId: 'company-1',
          email: 'person@example.test',
          memberRole: 'viewer',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
        }],
        [{ email: 'person@example.test', status: 'active', emailVerifiedAt: new Date() }],
        [],
      ],
    });

    await expect(harness.service.accept('user-1', 'A'.repeat(43)))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insertValues.some((entry) => entry.table === companyMembers)).toBe(false);
  });

  it('rejects a duplicate membership race as a conflict', async () => {
    const harness = createHarness({
      selectRows: [
        [{
          id: 'invitation-1',
          companyId: 'company-1',
          email: 'person@example.test',
          memberRole: 'viewer',
          status: 'pending',
          expiresAt: new Date(Date.now() + 60_000),
        }],
        [{
          email: 'person@example.test',
          status: 'active',
          emailVerifiedAt: new Date(),
        }],
        [{ role: 'employer' }],
      ],
    });
    const txInsert = harness.tx.insert as unknown as ReturnType<typeof vi.fn>;
    txInsert.mockImplementationOnce(() => ({
      values: vi.fn(() => Promise.reject(Object.assign(new Error('duplicate key'), { code: '23505' }))),
    }));

    await expect(harness.service.accept('user-1', 'A'.repeat(43)))
      .rejects.toBeInstanceOf(ConflictException);
  });
});
