import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { auditLogs, companyMembers, companyOwnershipTransfers, conversationMembers, notifications } from '../database/schema.js';
import type { KarbanDatabase } from '../database/database.module.js';
import { CompanyMembersService } from './company-members.service.js';

type Row = Record<string, unknown>;

function createHarness(options: {
  selectRows?: Row[][];
  conversationRows?: Row[];
  removedRows?: Row[];
} = {}) {
  const selectRows = [...(options.selectRows ?? [])];
  const deleteCalls: Array<{ table: unknown }> = [];
  const insertCalls: Array<{ table: unknown; values: unknown }> = [];
  const updateCalls: Array<{ table: unknown; values: unknown }> = [];
  const query: Record<string, ReturnType<typeof vi.fn>> = {};
  query.where = vi.fn(() => query);
  query.orderBy = vi.fn(() => query);
  query.for = vi.fn(() => query);
  query.limit = vi.fn(async () => selectRows.shift() ?? []);
  const txSelect = vi.fn(() => ({ from: vi.fn(() => query) }));
  const txDelete = vi.fn((table: unknown) => ({
    where: vi.fn(() => ({
      returning: vi.fn(async () => {
        deleteCalls.push({ table });
        return table === conversationMembers
          ? options.conversationRows ?? []
          : options.removedRows ?? [];
      }),
    })),
  }));
  const txInsert = vi.fn((table: unknown) => ({
    values: vi.fn(async (values: unknown) => { insertCalls.push({ table, values }); }),
  }));
  const txUpdate = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => ({
      where: vi.fn(async () => { updateCalls.push({ table, values }); }),
    })),
  }));
  const tx = { select: txSelect, delete: txDelete, insert: txInsert, update: txUpdate };
  const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx));
  const db = {
    transaction,
    select: vi.fn(() => ({ from: vi.fn(() => query) })),
  } as unknown as KarbanDatabase;
  return {
    service: new CompanyMembersService(db),
    db, transaction, txSelect, txDelete, deleteCalls, insertCalls, updateCalls,
  };
}

describe('CompanyMembersService', () => {
  it('removes a non-owner and revokes only that member’s company conversation memberships', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ id: 'owner-1' }],
        [{ id: 'member-1' }],
        [],
        [
          { companyId: 'company-1', userId: 'owner-1', memberRole: 'owner' },
          { companyId: 'company-1', userId: 'member-1', memberRole: 'recruiter' },
        ],
      ],
      conversationRows: [{ conversationId: 'conversation-1' }, { conversationId: 'conversation-2' }],
      removedRows: [{ userId: 'member-1' }],
    });

    await expect(harness.service.remove('owner-1', 'member-1')).resolves.toEqual({
      userId: 'member-1',
      status: 'removed',
      conversationMembershipsRevoked: 2,
    });

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.deleteCalls).toEqual([
      { table: conversationMembers },
      { table: companyMembers },
    ]);
    expect(harness.insertCalls).toContainEqual({
      table: notifications,
      values: expect.objectContaining({ userId: 'member-1', type: 'company_membership_removed' }),
    });
    expect(harness.insertCalls).toContainEqual({
      table: auditLogs,
      values: expect.objectContaining({
        actorUserId: 'owner-1',
        action: 'company.member.removed',
        entityId: 'member-1',
        metadata: expect.objectContaining({ removedRole: 'recruiter', conversationMembershipsRevoked: 2 }),
      }),
    });
  });

  it('revokes a pending ownership transfer before removing its target member', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ id: 'owner-1' }],
        [{ id: 'member-1' }],
        [{ id: 'transfer-1', expiresAt: new Date(Date.now() + 60_000) }],
        [
          { companyId: 'company-1', userId: 'owner-1', memberRole: 'owner' },
          { companyId: 'company-1', userId: 'member-1', memberRole: 'recruiter' },
        ],
      ],
      removedRows: [{ userId: 'member-1' }],
    });

    await expect(harness.service.remove('owner-1', 'member-1')).resolves.toMatchObject({ status: 'removed' });
    expect(harness.updateCalls).toContainEqual({
      table: companyOwnershipTransfers,
      values: expect.objectContaining({ status: 'revoked', revokedAt: expect.any(Date) }),
    });
  });

  it('does not allow a recruiter to remove another member', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'recruiter' }],
        [{ id: 'owner-1' }],
        [{ id: 'recruiter-1' }],
        [],
        [
          { companyId: 'company-1', userId: 'owner-1', memberRole: 'owner' },
          { companyId: 'company-1', userId: 'recruiter-1', memberRole: 'recruiter' },
          { companyId: 'company-1', userId: 'viewer-1', memberRole: 'viewer' },
        ],
      ],
    });

    await expect(harness.service.remove('recruiter-1', 'viewer-1'))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.deleteCalls).toHaveLength(0);
    expect(harness.insertCalls).toHaveLength(0);
  });

  it('fails closed when historical data has multiple owners', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ id: 'owner-1' }],
        [{ id: 'recruiter-1' }],
        [],
        [
          { companyId: 'company-1', userId: 'owner-1', memberRole: 'owner' },
          { companyId: 'company-1', userId: 'legacy-owner-2', memberRole: 'owner' },
          { companyId: 'company-1', userId: 'recruiter-1', memberRole: 'recruiter' },
        ],
      ],
    });

    await expect(harness.service.remove('owner-1', 'recruiter-1'))
      .rejects.toBeInstanceOf(ConflictException);
    expect(harness.deleteCalls).toHaveLength(0);
  });

  it('does not allow deleting an owner through member removal', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ id: 'owner-1' }],
        [{ id: 'owner-2' }],
        [],
        [
          { companyId: 'company-1', userId: 'owner-1', memberRole: 'owner' },
          { companyId: 'company-1', userId: 'owner-2', memberRole: 'owner' },
        ],
      ],
    });

    await expect(harness.service.remove('owner-1', 'owner-2'))
      .rejects.toBeInstanceOf(ConflictException);
    expect(harness.deleteCalls).toHaveLength(0);
  });

  it('does not allow the current owner to remove themselves', async () => {
    const harness = createHarness();

    await expect(harness.service.remove('owner-1', 'owner-1'))
      .rejects.toBeInstanceOf(ConflictException);
    expect(harness.transaction).not.toHaveBeenCalled();
  });

  it('returns NotFound when the target is not a member', async () => {
    const harness = createHarness({
      selectRows: [
        [{ companyId: 'company-1', memberRole: 'owner' }],
        [{ id: 'owner-1' }],
        [{ id: 'missing-user' }],
        [],
        [{ companyId: 'company-1', userId: 'owner-1', memberRole: 'owner' }],
      ],
    });

    await expect(harness.service.remove('owner-1', 'missing-user'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.deleteCalls).toHaveLength(0);
  });
});
