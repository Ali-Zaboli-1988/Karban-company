import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { KarbanDatabase } from '../database/database.module.js';
import { interviewAppointments, notifications } from '../database/schema.js';
import { AppointmentsService } from './appointments.service.js';

function query(rows: unknown[]) {
  const builder: Record<string, ReturnType<typeof vi.fn> | ((resolve: (value: unknown[]) => void, reject?: (reason: unknown) => void) => void)> = {};
  for (const method of ['from', 'innerJoin', 'where', 'for', 'orderBy']) {
    builder[method] = vi.fn(() => builder);
  }
  builder.limit = vi.fn(async () => rows);
  return builder;
}

function createHarness(input: {
  dbSelectRows?: unknown[][];
  txSelectRows?: unknown[][];
  updateRows?: unknown[][];
  insertRows?: unknown[][];
} = {}) {
  const dbSelectRows = [...(input.dbSelectRows ?? [])];
  const txSelectRows = [...(input.txSelectRows ?? [])];
  const updateRows = [...(input.updateRows ?? [])];
  const insertRows = [...(input.insertRows ?? [])];
  const updates: Array<{ table: unknown; values: unknown }> = [];
  const inserts: Array<{ table: unknown; values: unknown }> = [];
  const dbQueries: ReturnType<typeof query>[] = [];
  const dbSelect = vi.fn(() => {
    const result = query(dbSelectRows.shift() ?? []);
    dbQueries.push(result);
    return result;
  });
  const txSelect = vi.fn(() => query(txSelectRows.shift() ?? []));
  const update = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updates.push({ table, values });
      const rows = updateRows.shift() ?? [];
      const result = Promise.resolve(rows) as Promise<unknown[]> & { returning: ReturnType<typeof vi.fn> };
      result.returning = vi.fn(async () => rows);
      return { where: vi.fn(() => result) };
    }),
  }));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      inserts.push({ table, values });
      const rows = insertRows.shift() ?? [];
      const result = Promise.resolve(rows) as Promise<unknown[]> & { returning: ReturnType<typeof vi.fn> };
      result.returning = vi.fn(async () => rows);
      return result;
    }),
  }));
  const tx = { select: txSelect, update, insert };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { select: dbSelect, transaction } as unknown as KarbanDatabase;
  return { db, dbSelect, dbQueries, txSelect, transaction, update, insert, updates, inserts };
}

const futureDate = () => new Date(Date.now() + 2 * 60 * 60 * 1000);
const createRows = [
  [{ id: 'application-1', candidateId: 'candidate-1', status: 'shortlisted', companyId: 'company-1', jobTitle: 'مهندس نرم‌افزار' }],
  [{ companyId: 'company-1', memberRole: 'recruiter' }],
  [{ id: 'candidate-1' }],
  [{ id: 'company-1', verificationStatus: 'verified' }],
];
const videoInput = (scheduledAt = futureDate().toISOString()) => ({
  scheduledAt, durationMinutes: 45, mode: 'video' as const, meetingUrl: 'https://meet.example.com/room/123',
});

describe('AppointmentsService proposal workflow', () => {
  it('creates a proposal only after locking the application, membership, candidate, and company', async () => {
    const scheduledAt = futureDate();
    const created = { id: 'appointment-1', applicationId: 'application-1', scheduledAt, durationMinutes: 45, mode: 'video', status: 'proposed' };
    const harness = createHarness({
      txSelectRows: [...createRows, [], []],
      insertRows: [[created], []],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.createProposal('employer-1', 'application-1', videoInput(scheduledAt.toISOString())))
      .resolves.toEqual(created);

    expect(harness.txSelect).toHaveBeenCalledTimes(6);
    expect(harness.insert).toHaveBeenCalledTimes(2);
    expect(harness.inserts[0]).toMatchObject({
      table: interviewAppointments,
      values: {
        applicationId: 'application-1', companyId: 'company-1', candidateId: 'candidate-1',
        employerId: 'employer-1', createdByUserId: 'employer-1', status: 'proposed', mode: 'video',
      },
    });
    expect(harness.inserts[1]).toMatchObject({
      table: notifications,
      values: expect.objectContaining({ userId: 'candidate-1', type: 'interview_proposed' }),
    });
  });

  it('does not allow a viewer to propose an interview', async () => {
    const harness = createHarness({
      txSelectRows: [
        createRows[0],
        [{ companyId: 'company-1', memberRole: 'viewer' }],
      ],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.createProposal('viewer-1', 'application-1', videoInput()))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('rejects invalid meeting URLs and insufficient notice before opening a transaction', async () => {
    const harness = createHarness();
    const service = new AppointmentsService(harness.db);

    await expect(service.createProposal('employer-1', 'application-1', {
      ...videoInput(), meetingUrl: 'http://meet.example.com/room',
    })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createProposal('employer-1', 'application-1', videoInput(new Date(Date.now() + 5_000).toISOString())))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(harness.transaction).not.toHaveBeenCalled();
  });

  it('requires the application to be shortlisted or already in interview', async () => {
    const rows = [...createRows];
    rows[0] = [{ id: 'application-1', candidateId: 'candidate-1', status: 'submitted', companyId: 'company-1', jobTitle: 'مهندس نرم‌افزار' }];
    const harness = createHarness({ txSelectRows: rows });
    const service = new AppointmentsService(harness.db);

    await expect(service.createProposal('employer-1', 'application-1', videoInput()))
      .rejects.toBeInstanceOf(ConflictException);
    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('rejects overlapping appointments for the same candidate or company', async () => {
    const harness = createHarness({
      txSelectRows: [...createRows, [], [{ id: 'appointment-overlap' }]],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.createProposal('employer-1', 'application-1', videoInput()))
      .rejects.toBeInstanceOf(ConflictException);
    expect(harness.insert).not.toHaveBeenCalled();
  });
});

describe('AppointmentsService candidate response', () => {
  it('accepts a proposal and moves a shortlisted application into interview', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ applicationId: 'application-1' }]],
      txSelectRows: [
        [{ id: 'application-1', status: 'shortlisted' }],
        [{ id: 'appointment-1', candidateId: 'candidate-1', employerId: 'employer-1', status: 'proposed', scheduledAt: futureDate() }],
      ],
      updateRows: [[{ id: 'appointment-1' }], []],
      insertRows: [[]],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.respond('candidate-1', 'appointment-1', { status: 'accepted' }))
      .resolves.toEqual({ id: 'appointment-1', status: 'accepted' });
    expect(harness.updates[0]).toMatchObject({ table: interviewAppointments, values: { status: 'accepted' } });
    expect(harness.updates[1]).toMatchObject({ table: expect.anything(), values: { status: 'interview' } });
    expect(harness.inserts[0]).toMatchObject({ table: notifications, values: expect.objectContaining({ userId: 'employer-1', type: 'interview_accepted' }) });
  });

  it('prevents a different candidate from responding to the proposal', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ applicationId: 'application-1' }]],
      txSelectRows: [
        [{ id: 'application-1', status: 'shortlisted' }],
        [{ id: 'appointment-1', candidateId: 'candidate-owner', employerId: 'employer-1', status: 'proposed', scheduledAt: futureDate() }],
      ],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.respond('candidate-outsider', 'appointment-1', { status: 'accepted' }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.update).not.toHaveBeenCalled();
  });
});

describe('AppointmentsService candidate cancellation', () => {
  it('allows the owning candidate to cancel an accepted appointment and notifies the employer', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ applicationId: 'application-1' }]],
      txSelectRows: [
        [{ id: 'application-1' }],
        [{ id: 'appointment-1', candidateId: 'candidate-1', employerId: 'employer-1', status: 'accepted' }],
      ],
      insertRows: [[]],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.cancelByCandidate('candidate-1', 'appointment-1'))
      .resolves.toEqual({ id: 'appointment-1', status: 'cancelled' });
    expect(harness.updates[0]).toMatchObject({ table: interviewAppointments, values: { status: 'cancelled' } });
    expect(harness.inserts[0]).toMatchObject({ table: notifications, values: expect.objectContaining({ userId: 'employer-1', type: 'interview_cancelled' }) });
  });
});

describe('AppointmentsService employer actions', () => {
  it('applies a company-role filter when listing employer appointments', async () => {
    const harness = createHarness({ dbSelectRows: [[]] });
    const service = new AppointmentsService(harness.db);

    await expect(service.listForEmployer('viewer-1')).resolves.toEqual([]);
    expect(harness.dbQueries[0]?.where).toHaveBeenCalledOnce();
  });

  it('cancels only when the employer belongs to the appointment company', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ applicationId: 'application-1' }]],
      txSelectRows: [
        [{ id: 'application-1' }],
        [{ id: 'appointment-1', companyId: 'company-1', candidateId: 'candidate-1', employerId: 'employer-1', status: 'proposed' }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
      ],
      insertRows: [[]],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.cancel('employer-1', 'appointment-1'))
      .resolves.toEqual({ id: 'appointment-1', status: 'cancelled' });
    expect(harness.updates[0]).toMatchObject({ table: interviewAppointments, values: { status: 'cancelled' } });
    expect(harness.inserts[0]).toMatchObject({ table: notifications, values: expect.objectContaining({ userId: 'candidate-1', type: 'interview_cancelled' }) });
  });

  it('marks an accepted appointment complete only after its full duration has elapsed', async () => {
    const startedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const harness = createHarness({
      dbSelectRows: [[{ applicationId: 'application-1' }]],
      txSelectRows: [
        [{ id: 'application-1' }],
        [{ id: 'appointment-1', companyId: 'company-1', candidateId: 'candidate-1', status: 'accepted', scheduledAt: startedAt, durationMinutes: 45 }],
        [{ companyId: 'company-1', memberRole: 'owner' }],
      ],
      insertRows: [[]],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.complete('employer-1', 'appointment-1'))
      .resolves.toEqual({ id: 'appointment-1', status: 'completed' });
    expect(harness.updates[0]).toMatchObject({ table: interviewAppointments, values: { status: 'completed' } });
    expect(harness.inserts[0]).toMatchObject({ table: notifications, values: expect.objectContaining({ userId: 'candidate-1', type: 'interview_completed' }) });
  });

  it('rejects cancellation by an employer outside the company', async () => {
    const harness = createHarness({
      dbSelectRows: [[{ applicationId: 'application-1' }]],
      txSelectRows: [
        [{ id: 'application-1' }],
        [{ id: 'appointment-1', companyId: 'company-1', candidateId: 'candidate-1', employerId: 'employer-1', status: 'proposed' }],
        [],
      ],
    });
    const service = new AppointmentsService(harness.db);

    await expect(service.cancel('employer-outsider', 'appointment-1'))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.update).not.toHaveBeenCalled();
  });
});
