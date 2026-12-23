import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, companies } from '../database/schema.js';
import { CompaniesService } from './companies.service.js';

type Row = Record<string, unknown>;

function createHarness(membershipRows: Row[], updatedRows: Row[] = [{
  id: 'company-1', name: 'شرکت جدید', verificationStatus: 'pending',
}]) {
  const insertValues: Array<{ table: unknown; values: unknown }> = [];
  const updateValues: Array<{ table: unknown; values: unknown }> = [];
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => {
        const builder = {
          for: vi.fn(() => builder),
          limit: vi.fn(async () => membershipRows),
        };
        return builder;
      }),
    })),
  }));
  const update = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updateValues.push({ table, values });
      return {
        where: vi.fn(() => ({ returning: vi.fn(async () => updatedRows) })),
      };
    }),
  }));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn(async (values: unknown) => { insertValues.push({ table, values }); }),
  }));
  const tx = { select, update, insert };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { transaction } as unknown as KarbanDatabase;
  return { db, transaction, select, update, insert, insertValues, updateValues };
}

describe('CompaniesService membership context', () => {
  it('returns the authenticated member role with the company profile', async () => {
    const row = { id: 'company-1', name: 'شرکت نمونه', slug: 'company-sample', verificationStatus: 'verified', memberRole: 'viewer' };
    const builder: Record<string, ReturnType<typeof vi.fn>> = {};
    builder.innerJoin = vi.fn(() => builder);
    builder.where = vi.fn(() => builder);
    builder.limit = vi.fn(async () => [row]);
    const db = { select: vi.fn(() => ({ from: vi.fn(() => builder) })) } as unknown as KarbanDatabase;

    await expect(new CompaniesService(db).mine('viewer-1')).resolves.toEqual(row);
    expect(builder.limit).toHaveBeenCalledWith(1);
  });
});

describe('CompaniesService update authorization', () => {
  it('allows only the owner to update company details and records an audit event atomically', async () => {
    const harness = createHarness([{ companyId: 'company-1', memberRole: 'owner' }]);
    const result = await new CompaniesService(harness.db).update('owner-1', 'company-1', { name: ' شرکت جدید ' });

    expect(result).toEqual({ id: 'company-1', name: 'شرکت جدید', verificationStatus: 'pending' });
    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.select).toHaveBeenCalledOnce();
    expect(harness.updateValues[0]).toMatchObject({
      table: companies,
      values: { name: 'شرکت جدید' },
    });
    expect(harness.insertValues[0]).toMatchObject({
      table: auditLogs,
      values: {
        actorUserId: 'owner-1',
        action: 'company.updated',
        entityType: 'company',
        entityId: 'company-1',
        metadata: { changedFields: ['name'] },
      },
    });
  });

  it('rejects a non-owner member without updating company data or writing an audit event', async () => {
    const harness = createHarness([{ companyId: 'company-1', memberRole: 'member' }]);

    await expect(new CompaniesService(harness.db).update('member-1', 'company-1', { name: 'تغییر غیرمجاز' }))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('does not disclose or modify a company when the caller has no membership', async () => {
    const harness = createHarness([]);

    await expect(new CompaniesService(harness.db).update('outsider-1', 'company-1', { name: 'تغییر' }))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });
});
