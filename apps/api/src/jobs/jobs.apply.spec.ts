import { ForbiddenException, NotFoundException, ConflictException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import {
  applications,
  conversations,
  conversationMembers,
} from '../database/schema.js';
import { JobsService } from './jobs.service.js';

function harness(input: {
  profile?: Array<{ userId: string }>;
  job?: Array<{ id: string; createdByUserId: string }>;
  application?: Array<{ id: string; status: string }>;
  conversation?: Array<{ id: string }>;
}) {
  const lockModes: string[] = [];
  const insertCalls: Array<{ table: unknown; values: unknown }> = [];
  const profileRows = input.profile ?? [{ userId: 'candidate-1' }];
  const jobRows = input.job ?? [{ id: 'job-1', createdByUserId: 'employer-1' }];
  const applicationRows = [...(input.application ?? [{ id: 'application-1', status: 'submitted' }])];
  const conversationRows = [...(input.conversation ?? [{ id: 'conversation-1' }])];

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
  query.limit.mockImplementation(async () => jobRows);

  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => profileRows),
      })),
    })),
  }));

  const tx = {
    select: vi.fn(() => query),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: unknown) => {
        insertCalls.push({ table, values });
        if (table === applications) {
          return {
            onConflictDoNothing: () => ({
              returning: async () => applicationRows,
            }),
          };
        }
        if (table === conversations) {
          return {
            returning: async () => conversationRows,
          };
        }
        return Promise.resolve(undefined);
      }),
    })),
  };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { select, transaction } as unknown as KarbanDatabase;

  return { db, select, transaction, tx, lockModes, insertCalls };
}

describe('JobsService apply publication race protection', () => {
  it('locks and rechecks the published verified job inside the application transaction', async () => {
    const mocks = harness({});
    const service = new JobsService(mocks.db);

    await expect(service.apply('candidate-1', 'job-1', ' cover letter '))
      .resolves.toEqual({
        id: 'application-1',
        status: 'submitted',
        conversationId: 'conversation-1',
      });

    expect(mocks.lockModes).toEqual(['update']);
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.insertCalls).toEqual([
      expect.objectContaining({
        table: applications,
        values: {
          jobId: 'job-1',
          candidateId: 'candidate-1',
          coverLetter: 'cover letter',
          status: 'submitted',
        },
      }),
      expect.objectContaining({
        table: conversations,
        values: { applicationId: 'application-1' },
      }),
      expect.objectContaining({
        table: conversationMembers,
        values: [
          { conversationId: 'conversation-1', userId: 'candidate-1' },
          { conversationId: 'conversation-1', userId: 'employer-1' },
        ],
      }),
    ]);
  });

  it('rejects application when the job became unavailable before the transaction acquired its lock', async () => {
    const mocks = harness({ job: [] });
    const service = new JobsService(mocks.db);

    await expect(service.apply('candidate-1', 'job-1'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(mocks.lockModes).toEqual(['update']);
    expect(mocks.insertCalls).toHaveLength(0);
  });

  it('rejects accounts without a candidate profile before opening a transaction', async () => {
    const mocks = harness({ profile: [] });
    const service = new JobsService(mocks.db);

    await expect(service.apply('user-without-profile', 'job-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.insertCalls).toHaveLength(0);
  });

  it('does not create a conversation when the unique application constraint reports a duplicate', async () => {
    const mocks = harness({ application: [] });
    const service = new JobsService(mocks.db);

    await expect(service.apply('candidate-1', 'job-1'))
      .rejects.toBeInstanceOf(ConflictException);

    expect(mocks.insertCalls).toHaveLength(1);
    expect(mocks.insertCalls[0]?.table).toBe(applications);
  });
});
