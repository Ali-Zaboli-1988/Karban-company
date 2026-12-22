import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, jobs, reports, supportTickets } from '../database/schema.js';
import { AdminService } from './admin.service.js';

type SelectRow = Record<string, unknown>;

function transactionHarness(input: {
  selectRows: SelectRow[][];
  updateRows?: Array<Array<{ id: string }>>;
}): {
  db: KarbanDatabase;
  transaction: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  updateValues: unknown[];
  auditValues: unknown[];
} {
  const selectRows = [...input.selectRows];
  const updateRows = [...(input.updateRows ?? [[{ id: 'job-1' }]])];
  const updateValues: unknown[] = [];
  const auditValues: unknown[] = [];
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        for: vi.fn(() => ({
          limit: vi.fn(async () => selectRows.shift() ?? []),
        })),
      })),
    })),
  }));
  const update = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updateValues.push({ table, values });
      return {
        where: vi.fn(() => ({
          returning: vi.fn(async () => updateRows.shift() ?? []),
        })),
      };
    }),
  }));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn(async (values: unknown) => {
      auditValues.push({ table, values });
    }),
  }));
  const tx = { select, update, insert };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { transaction } as unknown as KarbanDatabase;
  return { db, transaction, update, insert, select, updateValues, auditValues };
}

function service(db: KarbanDatabase): AdminService {
  return new AdminService(db, {} as never);
}

describe('AdminService job review concurrency', () => {
  it('locks the job and company, then atomically updates status and writes the audit log', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'job-1', companyId: 'company-1', status: 'pending_review' }],
        [{ verificationStatus: 'verified' }],
      ],
      updateRows: [[{ id: 'job-1' }]],
    });

    const result = await service(harness.db).reviewJob(
      'admin-1',
      'job-1',
      { action: 'approve' },
      '127.0.0.1',
    );

    expect(result).toEqual({ id: 'job-1', status: 'published' });
    expect(harness.select).toHaveBeenCalledTimes(2);
    expect(harness.updateValues).toHaveLength(1);
    expect(harness.updateValues[0]).toMatchObject({
      table: jobs,
      values: { status: 'published' },
    });
    expect(harness.auditValues).toHaveLength(1);
    expect(harness.auditValues[0]).toMatchObject({
      table: auditLogs,
      values: {
        actorUserId: 'admin-1',
        action: 'job.approved',
        entityType: 'job',
        entityId: 'job-1',
        metadata: { previousStatus: 'pending_review', nextStatus: 'published' },
        ipAddress: '127.0.0.1',
      },
    });
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it('does not update or audit a job that another reviewer has already processed', async () => {
    const harness = transactionHarness({
      selectRows: [[{ id: 'job-1', companyId: 'company-1', status: 'published' }]],
    });

    await expect(service(harness.db).reviewJob('admin-2', 'job-1', { action: 'reject', reason: 'duplicate' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.select).toHaveBeenCalledOnce();
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('does not publish an ad when the company is no longer verified', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'job-1', companyId: 'company-1', status: 'pending_review' }],
        [{ verificationStatus: 'rejected' }],
      ],
    });

    await expect(service(harness.db).reviewJob('admin-1', 'job-1', { action: 'approve' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('does not create a successful audit record when the conditional update returns no row', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'job-1', companyId: 'company-1', status: 'pending_review' }],
        [{ verificationStatus: 'verified' }],
      ],
      updateRows: [[]],
    });

    await expect(service(harness.db).reviewJob('admin-1', 'job-1', { action: 'approve' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.insert).not.toHaveBeenCalled();
    expect(harness.auditValues).toHaveLength(0);
  });

  it('requires a reason before rejecting a job and opens no transaction', async () => {
    const harness = transactionHarness({ selectRows: [] });

    await expect(service(harness.db).reviewJob('admin-1', 'job-1', { action: 'reject' }))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(harness.transaction).not.toHaveBeenCalled();
    expect(harness.select).not.toHaveBeenCalled();
  });

  it('updates a support ticket and writes its audit event in the same transaction', async () => {
    const harness = transactionHarness({
      selectRows: [],
      updateRows: [[{ id: 'ticket-1' }]],
    });

    const result = await service(harness.db).updateSupportTicket('support-1', 'ticket-1', 'resolved');

    expect(result).toEqual({ id: 'ticket-1', status: 'resolved' });
    expect(harness.updateValues[0]).toMatchObject({
      table: supportTickets,
      values: { status: 'resolved', assignedToUserId: 'support-1' },
    });
    expect(harness.auditValues[0]).toMatchObject({
      table: auditLogs,
      values: {
        actorUserId: 'support-1',
        action: 'support_ticket.status_changed',
        entityType: 'support_ticket',
        entityId: 'ticket-1',
        metadata: { status: 'resolved' },
      },
    });
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it('does not write a support-ticket audit event when the ticket does not exist', async () => {
    const harness = transactionHarness({ selectRows: [], updateRows: [[]] });

    await expect(service(harness.db).updateSupportTicket('support-1', 'missing-ticket', 'closed'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('updates a report and writes its audit event atomically', async () => {
    const harness = transactionHarness({
      selectRows: [],
      updateRows: [[{ id: 'report-1' }]],
    });

    const result = await service(harness.db).updateReport('admin-1', 'report-1', 'dismissed');

    expect(result).toEqual({ id: 'report-1', status: 'dismissed' });
    expect(harness.updateValues[0]).toMatchObject({
      table: reports,
      values: { status: 'dismissed', reviewedByUserId: 'admin-1' },
    });
    expect(harness.auditValues[0]).toMatchObject({
      table: auditLogs,
      values: {
        actorUserId: 'admin-1',
        action: 'report.dismissed',
        entityType: 'report',
        entityId: 'report-1',
        metadata: { status: 'dismissed' },
      },
    });
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it('does not write a report audit event if it is no longer open', async () => {
    const harness = transactionHarness({ selectRows: [], updateRows: [[]] });

    await expect(service(harness.db).updateReport('admin-1', 'report-1', 'reviewed'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('returns not found for an unknown job without reading company state', async () => {
    const harness = transactionHarness({ selectRows: [[]] });

    await expect(service(harness.db).reviewJob('admin-1', 'missing-job', { action: 'approve' }))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.select).toHaveBeenCalledOnce();
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });
});
