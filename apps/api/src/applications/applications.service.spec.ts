import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { KarbanDatabase } from '../database/database.module.js';
import { applications, interviewAppointments, notifications } from '../database/schema.js';
import type { UpdateApplicationStatusDto } from './dto/update-application-status.dto.js';
import { ApplicationsService, canTransitionApplicationStatus } from './applications.service.js';

function transactionHarness(input: {
  selectRows: unknown[][];
  updateRows?: Array<Array<{ id: string }>>;
}) {
  const selectRows = [...input.selectRows];
  const updateRows = [...(input.updateRows ?? [[{ id: 'application-1' }]])];
  const updates: Array<{ table: unknown; values: unknown }> = [];
  const inserts: Array<{ table: unknown; values: unknown }> = [];
  const lockModes: string[] = [];

  const createQuery = () => {
    const query = {
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
      for: vi.fn(),
      limit: vi.fn(),
    };
    query.from.mockReturnValue(query);
    query.innerJoin.mockReturnValue(query);
    query.where.mockReturnValue(query);
    query.for.mockImplementation((mode: string) => {
      lockModes.push(mode);
      return query;
    });
    query.limit.mockImplementation(async () => selectRows.shift() ?? []);
    return query;
  };

  const select = vi.fn(() => createQuery());
  const update = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updates.push({ table, values });
      return {
        where: vi.fn(() => ({
          returning: vi.fn(async () => updateRows.shift() ?? []),
        })),
      };
    }),
  }));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn(async (values: unknown) => {
      inserts.push({ table, values });
    }),
  }));
  const tx = { select, update, insert };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { transaction } as unknown as KarbanDatabase;

  return { db, transaction, select, update, insert, updates, inserts, lockModes };
}

describe('application status workflow', () => {
  it('allows forward progress from submitted to review', () => {
    expect(canTransitionApplicationStatus('submitted', 'viewed')).toBe(true);
    expect(canTransitionApplicationStatus('viewed', 'shortlisted')).toBe(true);
    expect(canTransitionApplicationStatus('shortlisted', 'interview')).toBe(true);
    expect(canTransitionApplicationStatus('interview', 'offered')).toBe(true);
    expect(canTransitionApplicationStatus('offered', 'hired')).toBe(true);
  });

  it('rejects backward transitions and changes after terminal states', () => {
    expect(canTransitionApplicationStatus('offered', 'viewed')).toBe(false);
    expect(canTransitionApplicationStatus('hired', 'rejected')).toBe(false);
    expect(canTransitionApplicationStatus('rejected', 'interview')).toBe(false);
    expect(canTransitionApplicationStatus('withdrawn', 'viewed')).toBe(false);
  });

  it('allows candidate withdrawal before a terminal state', () => {
    expect(canTransitionApplicationStatus('submitted', 'withdrawn')).toBe(true);
    expect(canTransitionApplicationStatus('interview', 'withdrawn')).toBe(true);
    expect(canTransitionApplicationStatus('hired', 'withdrawn')).toBe(false);
  });
});

describe('ApplicationsService applicant visibility', () => {
  it('does not expose applicant details to a company viewer', async () => {
    const rows = [[{ companyId: 'company-1', memberRole: 'viewer' }]];
    const select = vi.fn(() => {
      const result = rows.shift() ?? [];
      const builder: Record<string, ReturnType<typeof vi.fn>> = {};
      builder.from = vi.fn(() => builder);
      builder.where = vi.fn(() => builder);
      builder.innerJoin = vi.fn(() => builder);
      builder.limit = vi.fn(async () => result);
      return builder;
    });
    const service = new ApplicationsService({ select } as unknown as KarbanDatabase);

    await expect(service.forJob('viewer-1', 'job-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(select).toHaveBeenCalledOnce();
  });
});

describe('ApplicationsService concurrent status changes', () => {
  it('locks the application and atomically updates status with a candidate notification', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'application-1', candidateId: 'candidate-1', currentStatus: 'submitted', companyId: 'company-1' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
      ],
      updateRows: [[{ id: 'application-1' }]],
    });
    const service = new ApplicationsService(harness.db);
    const input: UpdateApplicationStatusDto = { status: 'viewed', employerNote: 'در حال بررسی' };

    await expect(service.updateStatus('employer-1', 'application-1', input))
      .resolves.toEqual({ id: 'application-1', status: 'viewed' });

    expect(harness.select).toHaveBeenCalledTimes(2);
    expect(harness.lockModes).toEqual(['update', 'update']);
    expect(harness.update).toHaveBeenCalledOnce();
    expect(harness.updates[0]).toMatchObject({
      table: applications,
      values: { status: 'viewed', employerNote: 'در حال بررسی' },
    });
    expect(harness.inserts).toEqual([expect.objectContaining({
      table: notifications,
      values: expect.objectContaining({
        userId: 'candidate-1',
        type: 'application_status_changed',
        data: { applicationId: 'application-1', status: 'viewed' },
      }),
    })]);
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it('does not let an employer update an application belonging to another company', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'application-1', candidateId: 'candidate-1', currentStatus: 'submitted', companyId: 'company-1' }],
        [],
      ],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.updateStatus('employer-2', 'application-1', { status: 'viewed' }))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('does not let a viewer change an application status', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'application-1', candidateId: 'candidate-1', currentStatus: 'submitted', companyId: 'company-1' }],
        [{ companyId: 'company-1', memberRole: 'viewer' }],
      ],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.updateStatus('viewer-1', 'application-1', { status: 'viewed' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('does not write an update or notification for an invalid transition', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'application-1', candidateId: 'candidate-1', currentStatus: 'hired', companyId: 'company-1' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
      ],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.updateStatus('employer-1', 'application-1', { status: 'viewed' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('does not notify when a conditional application update loses a race', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'application-1', candidateId: 'candidate-1', currentStatus: 'submitted', companyId: 'company-1' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
      ],
      updateRows: [[]],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.updateStatus('employer-1', 'application-1', { status: 'viewed' }))
      .rejects.toBeInstanceOf(ConflictException);

    expect(harness.insert).not.toHaveBeenCalled();
  });
});

describe('ApplicationsService candidate withdrawal authorization', () => {
  it('prevents a different candidate from withdrawing the application', async () => {
    const harness = transactionHarness({
      selectRows: [[{
        id: 'application-1',
        candidateId: 'candidate-owner',
        status: 'submitted',
        employerId: 'employer-1',
      }]],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.withdraw('candidate-outsider', 'application-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(harness.update).not.toHaveBeenCalled();
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('cancels active interview appointments when an employer rejects an application', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'application-1', candidateId: 'candidate-1', currentStatus: 'shortlisted', companyId: 'company-1' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
      ],
      updateRows: [[{ id: 'application-1' }]],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.updateStatus('employer-1', 'application-1', { status: 'rejected' }))
      .resolves.toEqual({ id: 'application-1', status: 'rejected' });
    expect(harness.updates[1]).toMatchObject({ table: interviewAppointments, values: { status: 'cancelled' } });
  });

  it('locks and conditionally withdraws an application before notifying the employer', async () => {
    const harness = transactionHarness({
      selectRows: [[{
        id: 'application-1',
        candidateId: 'candidate-1',
        status: 'submitted',
        employerId: 'employer-1',
      }]],
      updateRows: [[{ id: 'application-1' }]],
    });
    const service = new ApplicationsService(harness.db);

    await expect(service.withdraw('candidate-1', 'application-1'))
      .resolves.toEqual({ id: 'application-1', status: 'withdrawn' });

    expect(harness.lockModes).toEqual(['update']);
    expect(harness.updates[0]).toMatchObject({
      table: applications,
      values: { status: 'withdrawn' },
    });
    expect(harness.updates[1]).toMatchObject({
      table: interviewAppointments,
      values: { status: 'cancelled' },
    });
    expect(harness.inserts).toEqual([expect.objectContaining({
      table: notifications,
      values: expect.objectContaining({
        userId: 'employer-1',
        type: 'application_withdrawn',
        data: { applicationId: 'application-1' },
      }),
    })]);
    expect(harness.transaction).toHaveBeenCalledOnce();
  });
});


describe('ApplicationsService employer dashboard statistics', () => {
  function statsHarness(results: unknown[][]) {
    const queue = [...results];
    const select = vi.fn(() => {
      const rows = queue.shift() ?? [];
      const query = {
        from: vi.fn(() => query),
        innerJoin: vi.fn(() => query),
        where: vi.fn(() => query),
        orderBy: vi.fn(() => query),
        limit: vi.fn(async () => rows),
      };
      return query;
    });
    return { db: { select } as unknown as KarbanDatabase, select };
  }

  it('returns company-scoped job, application, pipeline, recent, and top-job statistics', async () => {
    const recent = [{ id: 'application-1', status: 'interview', jobTitle: 'برنامه‌نویس', candidateName: 'کارجوی نمونه' }];
    const top = [{ id: 'job-1', title: 'برنامه‌نویس', viewCount: 120, applicationCount: 8 }];
    const harness = statsHarness([
      [{ companyId: 'company-1', memberRole: 'owner' }],
      [{ totalJobs: 4, publishedJobs: 2, pendingReviewJobs: 1, totalViews: 350 }],
      [{ totalApplications: 12, submitted: 2, viewed: 1, shortlisted: 2, interview: 3, offered: 1, hired: 1, rejected: 1, withdrawn: 1 }],
      recent,
      top,
    ]);

    await expect(new ApplicationsService(harness.db).employerDashboardStats('employer-1')).resolves.toEqual({
      totalJobs: 4,
      publishedJobs: 2,
      pendingReviewJobs: 1,
      totalViews: 350,
      totalApplications: 12,
      pipelineApplications: 9,
      applicationStatusCounts: {
        submitted: 2, viewed: 1, shortlisted: 2, interview: 3,
        offered: 1, hired: 1, rejected: 1, withdrawn: 1,
      },
      recentApplications: recent,
      topJobs: top,
    });
    expect(harness.select).toHaveBeenCalledTimes(5);
  });

  it('returns aggregate dashboard data to viewers without querying applicant identities', async () => {
    const top = [{ id: 'job-1', title: 'برنامه‌نویس', viewCount: 120, applicationCount: 8 }];
    const harness = statsHarness([
      [{ companyId: 'company-1', memberRole: 'viewer' }],
      [{ totalJobs: 4, publishedJobs: 2, pendingReviewJobs: 1, totalViews: 350 }],
      [{ totalApplications: 12, submitted: 2, viewed: 1, shortlisted: 2, interview: 3, offered: 1, hired: 1, rejected: 1, withdrawn: 1 }],
      top,
    ]);

    await expect(new ApplicationsService(harness.db).employerDashboardStats('viewer-1')).resolves.toMatchObject({
      totalJobs: 4,
      totalApplications: 12,
      recentApplications: [],
      topJobs: top,
    });
    expect(harness.select).toHaveBeenCalledTimes(4);
  });

  it('does not return statistics when the employer has no company membership', async () => {
    const harness = statsHarness([[]]);

    await expect(new ApplicationsService(harness.db).employerDashboardStats('employer-1'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.select).toHaveBeenCalledOnce();
  });
});
