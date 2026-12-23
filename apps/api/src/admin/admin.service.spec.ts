import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, candidateProfiles, candidateSkills, jobs, messages, notifications, refreshSessions, reportAppeals, reports, users } from '../database/schema.js';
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
  const select = vi.fn(() => {
    const query = {
      limit: vi.fn(async () => selectRows.shift() ?? []),
      for: vi.fn(() => query),
    };
    return {
      from: vi.fn(() => ({ where: vi.fn(() => query) })),
    };
  });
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
      values: { status: 'published', publishedAt: expect.any(Date), expiresAt: expect.any(Date) },
    });
    const publication = harness.updateValues[0].values as { publishedAt: Date; expiresAt: Date };
    expect(publication.expiresAt.getTime() - publication.publishedAt.getTime()).toBe(30 * 24 * 60 * 60 * 1000);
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

  it('updates a report and writes its audit event atomically', async () => {
    const harness = transactionHarness({
      selectRows: [[{ id: 'report-1', targetType: 'job', targetId: 'job-1', status: 'open' }]],
      updateRows: [[{ id: 'report-1' }]],
    });

    const result = await service(harness.db).updateReport('admin-1', 'report-1', { status: 'dismissed' });

    expect(result).toEqual({ id: 'report-1', status: 'dismissed', action: null });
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
    const harness = transactionHarness({ selectRows: [[{ id: 'report-1', targetType: 'job', targetId: 'job-1', status: 'reviewed' }]], updateRows: [[]] });

    await expect(service(harness.db).updateReport('admin-1', 'report-1', { status: 'reviewed' }))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('hides a reported job, records its previous state, notifies its owner, and audits atomically', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'report-1', targetType: 'job', targetId: 'job-1', status: 'open' }],
        [{ status: 'published' }],
        [{ userId: 'employer-1' }],
      ],
      updateRows: [[{ id: 'report-1' }]],
    });

    await expect(service(harness.db).updateReport('admin-1', 'report-1', {
      status: 'actioned', action: 'hide_content', resolutionNote: 'این آگهی اطلاعات گمراه‌کننده دارد.',
    })).resolves.toEqual({ id: 'report-1', status: 'actioned', action: 'hide_content' });

    expect(harness.updateValues[0]).toMatchObject({ table: jobs, values: { status: 'rejected' } });
    expect(harness.updateValues[1]).toMatchObject({
      table: reports,
      values: { status: 'actioned', moderationAction: 'hide_content', moderationPreviousState: { status: 'published' } },
    });
    expect(harness.auditValues).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: notifications, values: [expect.objectContaining({ userId: 'employer-1', type: 'moderation_action_taken' })] }),
      expect.objectContaining({ table: auditLogs, values: expect.objectContaining({ action: 'report.actioned' }) }),
    ]));
  });

  it('hides a reported message and redacts its existing notification preview', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'report-3', targetType: 'message', targetId: 'message-1', status: 'open' }],
        [{ moderationHiddenAt: null }],
        [{ userId: 'sender-1' }],
      ],
      updateRows: [[{ id: 'report-3' }]],
    });

    await service(harness.db).updateReport('admin-1', 'report-3', {
      status: 'actioned', action: 'hide_content', resolutionNote: 'این پیام حاوی محتوای آزاردهنده است.',
    });
    expect(harness.updateValues[0]).toMatchObject({ table: messages, values: { moderationHiddenByUserId: 'admin-1' } });
    expect(harness.updateValues[1]).toMatchObject({ table: notifications, values: { body: 'این پیام توسط ناظر مخفی شده است.' } });
  });

  it('suspends a reported user but protects privileged admin/support accounts', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ id: 'report-1', targetType: 'user', targetId: 'candidate-1', status: 'open' }],
        [{ id: 'candidate-1', status: 'active' }],
        [],
        [{ isPublic: true }],
      ],
      updateRows: [[{ id: 'report-1' }]],
    });

    await service(harness.db).updateReport('admin-1', 'report-1', {
      status: 'actioned', action: 'suspend_user', resolutionNote: 'تخلف جدی از مقررات ثبت شد.',
    });
    expect(harness.updateValues[0]).toMatchObject({ table: users, values: { status: 'suspended' } });
    expect(harness.updateValues[1]).toMatchObject({ table: candidateProfiles, values: { isPublic: false } });

    const privileged = transactionHarness({
      selectRows: [
        [{ id: 'report-2', targetType: 'user', targetId: 'admin-target', status: 'open' }],
        [{ id: 'admin-target', status: 'active' }],
        [{ role: 'admin' }],
      ],
    });
    await expect(service(privileged.db).updateReport('admin-1', 'report-2', {
      status: 'actioned', action: 'suspend_user', resolutionNote: 'دلیل ثبت‌شده برای تعلیق حساب.',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(privileged.update).not.toHaveBeenCalled();
  });

  it('restores profile visibility when an appeal is accepted', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ reportId: 'report-1' }],
        [{ id: 'report-1', targetType: 'profile', targetId: 'candidate-1', status: 'actioned', moderationAction: 'hide_content', moderationPreviousState: { isPublic: true } }],
        [{ id: 'appeal-1', reportId: 'report-1', appellantUserId: 'candidate-1', status: 'open' }],
      ],
    });

    await expect(service(harness.db).reviewAppeal('admin-1', 'appeal-1', {
      status: 'accepted', decisionNote: 'بررسی مجدد نشان داد گزارش معتبر نبوده است.',
    })).resolves.toEqual({ id: 'appeal-1', status: 'accepted' });
    expect(harness.updateValues[0]).toMatchObject({
      table: candidateProfiles,
      values: { isPublic: true, moderationHiddenAt: null, moderationHiddenByUserId: null },
    });
    expect(harness.updateValues[1]).toMatchObject({ table: reportAppeals, values: { status: 'accepted' } });
    expect(harness.updateValues[2]).toMatchObject({ table: reports, values: { status: 'appeal_accepted' } });
  });

  it('revokes every prior refresh session when an appeal restores a suspended account', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ reportId: 'report-2' }],
        [{ id: 'report-2', targetType: 'user', targetId: 'candidate-2', status: 'actioned', moderationAction: 'suspend_user', moderationPreviousState: { userStatus: 'active', profileIsPublic: true } }],
        [{ id: 'appeal-2', reportId: 'report-2', appellantUserId: 'candidate-2', status: 'open' }],
        [{ status: 'suspended' }],
      ],
    });

    await expect(service(harness.db).reviewAppeal('admin-1', 'appeal-2', {
      status: 'accepted', decisionNote: 'بازبینی انجام شد و تعلیق حساب اشتباه تشخیص داده شد.',
    })).resolves.toEqual({ id: 'appeal-2', status: 'accepted' });

    expect(harness.updateValues).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: users, values: { status: 'active', updatedAt: expect.any(Date) } }),
      expect.objectContaining({ table: refreshSessions, values: { revokedAt: expect.any(Date), replacedBySessionId: null } }),
    ]));
  });

  it('does not reactivate an account whose status changed after the moderation action', async () => {
    const harness = transactionHarness({
      selectRows: [
        [{ reportId: 'report-3' }],
        [{ id: 'report-3', targetType: 'user', targetId: 'candidate-3', status: 'actioned', moderationAction: 'suspend_user', moderationPreviousState: { userStatus: 'active' } }],
        [{ id: 'appeal-3', reportId: 'report-3', appellantUserId: 'candidate-3', status: 'open' }],
        [{ status: 'deleted' }],
      ],
    });

    await expect(service(harness.db).reviewAppeal('admin-1', 'appeal-3', {
      status: 'accepted', decisionNote: 'بررسی مجدد انجام شد و نیازمند رسیدگی دستی است.',
    })).rejects.toBeInstanceOf(ConflictException);
    expect(harness.updateValues).toHaveLength(0);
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


describe('AdminService candidate profile editing safeguards', () => {
  it('rejects an empty update without opening a transaction', async () => {
    const transaction = vi.fn();
    const db = { transaction } as unknown as KarbanDatabase;

    await expect(service(db).updateCandidateProfile('admin-1', 'candidate-1', {}))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects an inverted salary range without opening a transaction', async () => {
    const transaction = vi.fn();
    const db = { transaction } as unknown as KarbanDatabase;

    await expect(service(db).updateCandidateProfile('admin-1', 'candidate-1', {
      expectedSalaryMinRial: 20_000,
      expectedSalaryMaxRial: 10_000,
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects a name that becomes empty after Unicode normalization and trimming', async () => {
    const transaction = vi.fn();
    const db = { transaction } as unknown as KarbanDatabase;

    await expect(service(db).updateCandidateProfile('admin-1', 'candidate-1', { fullName: '   ' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });
});


describe('AdminService candidate skill editing', () => {
  it('validates new skills, preserves retained proficiency, and audits the change atomically', async () => {
    let selectIndex = 0;
    const select = vi.fn(() => {
      const index = selectIndex++;
      if (index === 0) {
        return { from: vi.fn(() => ({ where: vi.fn(() => ({ for: vi.fn(() => ({ limit: vi.fn(async () => [{ expectedSalaryMinRial: null, expectedSalaryMaxRial: null }]) })) })) })) };
      }
      if (index === 1) {
        return { from: vi.fn(() => ({ where: vi.fn(async () => [{ skillId: 'skill-existing', proficiency: 'advanced', yearsExperience: 7 }]) })) };
      }
      return { from: vi.fn(() => ({ where: vi.fn(() => ({ for: vi.fn(async () => [{ id: 'skill-new', categoryId: null, isActive: true }]) })) })) };
    });
    const updateReturning = vi.fn(async () => [{ userId: 'candidate-1' }]);
    const update = vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(() => ({ returning: updateReturning })) })) }));
    const deleteWhere = vi.fn(async () => undefined);
    const deleteFn = vi.fn(() => ({ where: deleteWhere }));
    const inserted: Array<{ table: unknown; values: unknown }> = [];
    const insert = vi.fn((table: unknown) => ({ values: vi.fn(async (values: unknown) => { inserted.push({ table, values }); }) }));
    const tx = { select, update, delete: deleteFn, insert };
    const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
    const db = { transaction } as unknown as KarbanDatabase;
    const adminService = service(db);
    vi.spyOn(adminService, 'getCandidateProfile').mockResolvedValue({ userId: 'candidate-1' } as never);

    await expect(adminService.updateCandidateProfile('admin-1', 'candidate-1', {
      skillIds: ['skill-existing', 'skill-new'],
    }, '127.0.0.1')).resolves.toEqual({ userId: 'candidate-1' });

    expect(select).toHaveBeenCalledTimes(3);
    expect(deleteFn).toHaveBeenCalledOnce();
    expect(inserted).toEqual(expect.arrayContaining([
      expect.objectContaining({
        table: candidateSkills,
        values: [
          { candidateId: 'candidate-1', skillId: 'skill-existing', proficiency: 'advanced', yearsExperience: 7 },
          { candidateId: 'candidate-1', skillId: 'skill-new', proficiency: 'intermediate', yearsExperience: null },
        ],
      }),
      expect.objectContaining({
        table: auditLogs,
        values: expect.objectContaining({
          actorUserId: 'admin-1', action: 'candidate_profile.admin_updated',
          entityId: 'candidate-1', metadata: { changedFields: ['skillIds'] }, ipAddress: '127.0.0.1',
        }),
      }),
    ]));
    expect(transaction).toHaveBeenCalledOnce();
  });

  it('rejects an inactive new skill without replacing existing skills or writing an audit event', async () => {
    let selectIndex = 0;
    const select = vi.fn(() => {
      const index = selectIndex++;
      if (index === 0) return { from: vi.fn(() => ({ where: vi.fn(() => ({ for: vi.fn(() => ({ limit: vi.fn(async () => [{ expectedSalaryMinRial: null, expectedSalaryMaxRial: null }]) })) })) })) };
      if (index === 1) return { from: vi.fn(() => ({ where: vi.fn(async () => []) })) };
      return { from: vi.fn(() => ({ where: vi.fn(() => ({ for: vi.fn(async () => [{ id: 'skill-disabled', categoryId: null, isActive: false }]) })) })) };
    });
    const deleteFn = vi.fn();
    const insert = vi.fn();
    const tx = { select, update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn(() => ({ returning: vi.fn(async () => [{ userId: 'candidate-1' }]) })) })) })), delete: deleteFn, insert };
    const db = { transaction: vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx)) } as unknown as KarbanDatabase;

    await expect(service(db).updateCandidateProfile('admin-1', 'candidate-1', { skillIds: ['skill-disabled'] }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(deleteFn).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
  });
});
