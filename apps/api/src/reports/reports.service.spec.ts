import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { reports, reportAppeals } from '../database/schema.js';
import { ReportsService } from './reports.service.js';

function query(rows: unknown[]) {
  const builder: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ['from', 'where', 'innerJoin', 'leftJoin', 'for', 'orderBy']) builder[method] = vi.fn(() => builder);
  builder.limit = vi.fn(async () => rows);
  return builder;
}

function createHarness(input: { selectRows?: unknown[][]; insertRows?: unknown[][] } = {}) {
  const selectRows = [...(input.selectRows ?? [])];
  const insertRows = [...(input.insertRows ?? [])];
  const insertValues: Array<{ table: unknown; values: unknown }> = [];
  const select = vi.fn(() => query(selectRows.shift() ?? []));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      insertValues.push({ table, values });
      const rows = insertRows.shift() ?? [];
      return {
        onConflictDoNothing: vi.fn(() => ({ returning: vi.fn(async () => rows) })),
        returning: vi.fn(async () => rows),
      };
    }),
  }));
  const execute = vi.fn(async () => undefined);
  const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({ select, insert, execute }));
  return { db: { select, insert, transaction } as unknown as KarbanDatabase, select, insert, insertValues, execute, transaction };
}

describe('ReportsService target validation', () => {
  it('keeps legacy job reports compatible while recording the normalized target', async () => {
    const report = { id: 'report-1', status: 'open', createdAt: new Date() };
    const harness = createHarness({
      selectRows: [
        [{ id: 'job-1', companyId: 'company-1', createdByUserId: 'employer-1', status: 'published' }],
        [],
        [],
      ],
      insertRows: [[report]],
    });
    const service = new ReportsService(harness.db);

    await expect(service.create('candidate-1', { jobId: 'job-1', reason: 'fake_job' })).resolves.toEqual(report);
    expect(harness.insertValues[0]).toMatchObject({
      table: reports,
      values: { reporterId: 'candidate-1', targetType: 'job', targetId: 'job-1', jobId: 'job-1', companyId: null },
    });
  });

  it('rejects reporting a job owned by the reporter', async () => {
    const harness = createHarness({ selectRows: [[{ id: 'job-1', companyId: 'company-1', createdByUserId: 'user-1', status: 'published' }]] });
    const service = new ReportsService(harness.db);

    await expect(service.create('user-1', { jobId: 'job-1', reason: 'spam' })).rejects.toBeInstanceOf(BadRequestException);
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('allows a conversation participant to report another participant’s message', async () => {
    const harness = createHarness({
      selectRows: [
        [{ id: 'message-1', senderId: 'employer-1', conversationId: 'conversation-1', moderationHiddenAt: null }],
        [{ conversationId: 'conversation-1' }],
        [],
      ],
      insertRows: [[{ id: 'report-2', status: 'open', createdAt: new Date() }]],
    });
    const service = new ReportsService(harness.db);

    await expect(service.create('candidate-1', {
      targetType: 'message', targetId: 'message-1', reason: 'harassment', details: 'پیام نامناسب',
    })).resolves.toMatchObject({ id: 'report-2', status: 'open' });
    expect(harness.insertValues[0]).toMatchObject({
      table: reports,
      values: { targetType: 'message', targetId: 'message-1', jobId: null, companyId: null },
    });
  });

  it('rejects message reports from users outside the conversation', async () => {
    const harness = createHarness({
      selectRows: [
        [{ id: 'message-1', senderId: 'employer-1', conversationId: 'conversation-1', moderationHiddenAt: null }],
        [],
      ],
    });
    const service = new ReportsService(harness.db);

    await expect(service.create('outsider-1', { targetType: 'message', targetId: 'message-1', reason: 'spam' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('rejects duplicate open reports and relies on the unique database constraint', async () => {
    const harness = createHarness({
      selectRows: [
        [{ id: 'job-1', companyId: 'company-1', createdByUserId: 'employer-1', status: 'published' }],
        [],
        [{ id: 'existing-report' }],
      ],
      insertRows: [[]],
    });
    const service = new ReportsService(harness.db);

    await expect(service.create('candidate-1', { jobId: 'job-1', reason: 'spam' }))
      .rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ReportsService appeals', () => {
  it('allows the owner of a moderated account to appeal', async () => {
    const appeal = { id: 'appeal-1', status: 'open', createdAt: new Date() };
    const harness = createHarness({
      selectRows: [[{ id: 'report-1', targetType: 'user', targetId: 'user-1', status: 'actioned', moderationAction: 'suspend_user' }]],
      insertRows: [[appeal]],
    });
    const service = new ReportsService(harness.db);

    await expect(service.createAppeal('user-1', 'report-1', { reason: 'این تصمیم اشتباه است و درخواست بازبینی دارم.' }))
      .resolves.toEqual(appeal);
    expect(harness.insertValues[0]).toMatchObject({
      table: reportAppeals,
      values: { reportId: 'report-1', appellantUserId: 'user-1' },
    });
  });

  it('does not allow the reporter or an unrelated user to appeal another account action', async () => {
    const harness = createHarness({
      selectRows: [[{ id: 'report-1', targetType: 'user', targetId: 'target-user', status: 'actioned', moderationAction: 'suspend_user' }]],
    });
    const service = new ReportsService(harness.db);

    await expect(service.createAppeal('unrelated-user', 'report-1', { reason: 'این تصمیم اشتباه است و درخواست بازبینی دارم.' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('allows only a company owner to appeal a company moderation action', async () => {
    const appeal = { id: 'appeal-1', status: 'open', createdAt: new Date() };
    const ownerHarness = createHarness({
      selectRows: [
        [{ id: 'report-1', targetType: 'company', targetId: 'company-1', status: 'actioned', moderationAction: 'suspend_company' }],
        [{ memberRole: 'owner' }],
      ],
      insertRows: [[appeal]],
    });
    await expect(new ReportsService(ownerHarness.db).createAppeal(
      'owner-1', 'report-1', { reason: 'این تصمیم اشتباه است و درخواست بازبینی دارم.' },
    )).resolves.toEqual(appeal);

    const recruiterHarness = createHarness({
      selectRows: [
        [{ id: 'report-2', targetType: 'company', targetId: 'company-1', status: 'actioned', moderationAction: 'suspend_company' }],
        [{ memberRole: 'recruiter' }],
      ],
    });
    await expect(new ReportsService(recruiterHarness.db).createAppeal(
      'recruiter-1', 'report-2', { reason: 'این تصمیم اشتباه است و درخواست بازبینی دارم.' },
    )).rejects.toBeInstanceOf(ForbiddenException);
    expect(recruiterHarness.insert).not.toHaveBeenCalled();
  });

  it('lists only appealable reports belonging to the authenticated account', async () => {
    const rows = [{ id: 'report-1', targetType: 'user', targetId: 'user-1', status: 'actioned', appealStatus: null }];
    const harness = createHarness({ selectRows: [rows] });
    const service = new ReportsService(harness.db);

    await expect(service.listAppealableReports('user-1')).resolves.toEqual(rows);
  });

  it('returns only the authenticated user’s appeal for the report', async () => {
    const appeal = { id: 'appeal-1', reportId: 'report-1', status: 'open', reason: 'درخواست بازبینی دارم.' };
    const harness = createHarness({ selectRows: [[appeal]] });
    const service = new ReportsService(harness.db);

    await expect(service.getMyAppeal('user-1', 'report-1')).resolves.toEqual(appeal);
  });
});
