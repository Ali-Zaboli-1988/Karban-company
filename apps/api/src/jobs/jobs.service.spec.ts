import { describe, expect, it } from 'vitest';
import { normalizePersian } from './jobs.service.js';

describe('normalizePersian', () => {
  it('normalizes Arabic yeh and kaf to Persian forms', () => {
    expect(normalizePersian('ي ك')).toBe('ی ک');
  });

  it('normalizes half-space and repeated whitespace', () => {
    expect(normalizePersian('نرم‌افزار   حسابداری')).toBe('نرم افزار حسابداری');
  });

  it('normalizes Persian and Arabic digits to ASCII', () => {
    expect(normalizePersian('۱۲۳ ٤٥٦')).toBe('123 456');
  });

  it('removes Arabic diacritics and normalizes compatibility characters', () => {
    expect(normalizePersian('كِتاب')).toBe('کتاب');
  });
});

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import type { CreateJobDto } from './dto/create-job.dto.js';
import { JobsService } from './jobs.service.js';

function createJobsHarness(
  transactionSelectRows: Array<Array<Record<string, unknown>>>,
  forReturnsBuilderIndexes: number[] = [],
  memberRole = 'owner',
) {
  const membershipQuery = {
    innerJoin: vi.fn(() => membershipQuery),
    where: vi.fn(() => membershipQuery),
    limit: vi.fn(async () => [{ companyId: 'company-1', companyName: 'شرکت نمونه', memberRole }]),
  };
  const dbSelect = vi.fn(() => ({ from: vi.fn(() => membershipQuery) }));
  let selectIndex = 0;
  const txSelect = vi.fn(() => {
    const rows = transactionSelectRows.shift() ?? [];
    const currentIndex = selectIndex++;
    const builder: Record<string, unknown> = {};
    builder.innerJoin = vi.fn(() => builder);
    builder.where = vi.fn(() => builder);
    builder.for = vi.fn(() => currentIndex === 0 || forReturnsBuilderIndexes.includes(currentIndex) ? builder : Promise.resolve(rows));
    builder.limit = vi.fn(async () => rows);
    return { from: vi.fn(() => builder) };
  });
  const txInsertValues: unknown[] = [];
  const txInsert = vi.fn(() => ({
    values: vi.fn((values: unknown) => {
      txInsertValues.push(values);
      return Object.assign(Promise.resolve([]), {
        returning: vi.fn(async () => [{ id: 'job-1', slug: 'job-1', status: 'pending_review' }]),
      });
    }),
  }));
  const tx = { select: txSelect, insert: txInsert };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { select: dbSelect, transaction } as unknown as KarbanDatabase;
  return { db, txSelect, txInsert, txInsertValues, transaction };
}

describe('JobsService publication lifetime', () => {
  it('does not start the 30-day expiry clock before moderation approval', async () => {
    const harness = createJobsHarness([[{ companyId: 'company-1', companyName: 'شرکت نمونه', memberRole: 'owner' }]]);
    const service = new JobsService(harness.db);
    const input = {
      title: 'مهندس نرم‌افزار', description: 'شرح آگهی معتبر', requirements: 'شرایط معتبر',
      employmentType: 'full_time', workplaceMode: 'remote',
    } as CreateJobDto;

    await expect(service.create('employer-1', input)).resolves.toMatchObject({ status: 'pending_review' });
    expect(harness.txInsertValues[0]).toMatchObject({ status: 'pending_review', expiresAt: null });
  });
});

describe('JobsService taxonomy validation', () => {
  it('rejects a skill assigned to an inactive category inside the job transaction', async () => {
    const harness = createJobsHarness([
      [{ companyId: 'company-1', companyName: 'شرکت نمونه', memberRole: 'owner' }],
      [{ id: 'skill-1', categoryId: 'category-1', isActive: true }],
      [],
    ]);
    const service = new JobsService(harness.db);
    const input = {
      title: 'مهندس نرم‌افزار', description: 'شرح آگهی معتبر', requirements: 'شرایط معتبر',
      employmentType: 'full_time', workplaceMode: 'remote', skillIds: ['skill-1'],
    } as CreateJobDto;

    await expect(service.create('employer-1', input)).rejects.toBeInstanceOf(BadRequestException);

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.txSelect).toHaveBeenCalledTimes(3);
    expect(harness.txInsert).not.toHaveBeenCalled();
  });

  it('rejects an inactive job category under a row lock before inserting the job', async () => {
    const harness = createJobsHarness([
      [{ companyId: 'company-1', companyName: 'شرکت نمونه', memberRole: 'owner' }],
      [],
    ], [1]);
    const service = new JobsService(harness.db);
    const input = {
      title: 'مهندس نرم‌افزار', description: 'شرح آگهی معتبر', requirements: 'شرایط معتبر',
      employmentType: 'full_time', workplaceMode: 'remote', categoryId: 'category-1',
    } as CreateJobDto;

    await expect(service.create('employer-1', input)).rejects.toBeInstanceOf(BadRequestException);

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.txSelect).toHaveBeenCalledTimes(2);
    expect(harness.txInsert).not.toHaveBeenCalled();
  });
});

describe('JobsService company role enforcement', () => {
  it('does not allow a viewer to create a job', async () => {
    const harness = createJobsHarness([
      [{ companyId: 'company-1', companyName: 'شرکت نمونه', memberRole: 'viewer' }],
    ], [], 'viewer');
    const service = new JobsService(harness.db);
    const input = {
      title: 'مهندس نرم‌افزار', description: 'شرح آگهی معتبر', requirements: 'شرایط معتبر',
      employmentType: 'full_time', workplaceMode: 'remote',
    } as CreateJobDto;

    await expect(service.create('viewer-1', input)).rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.txInsert).not.toHaveBeenCalled();
  });
});

describe('JobsService saved-search matching', () => {
  it('returns only a bounded chronological window for non-demo published matches', async () => {
    const rows = [{ id: 'job-1', title: 'React', slug: 'react', city: 'تهران', companyName: 'شرکت نمونه', publishedAt: new Date() }];
    const limit = vi.fn(async () => rows);
    const orderBy = vi.fn(() => ({ limit }));
    const where = vi.fn(() => ({ orderBy }));
    const innerJoin = vi.fn(() => ({ where }));
    const from = vi.fn(() => ({ innerJoin }));
    const select = vi.fn(() => ({ from }));
    const service = new JobsService({ select } as unknown as KarbanDatabase);

    await expect(service.findNewMatches({ q: 'React' }, new Date('2026-01-01'), new Date('2026-01-02'), null, 100))
      .resolves.toEqual(rows);
    expect(select).toHaveBeenCalledOnce();
    expect(where).toHaveBeenCalledOnce();
    expect(limit).toHaveBeenCalledWith(21);
  });
});
