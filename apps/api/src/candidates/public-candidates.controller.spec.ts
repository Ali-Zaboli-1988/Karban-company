import { NotFoundException } from '@nestjs/common';
import { CandidatesService } from './candidates.service.js';
import { PublicCandidatesController } from './public-candidates.controller.js';
import type { KarbanDatabase } from '../database/database.module.js';

function createPublicProfileHarness(
  profileRows: Array<Record<string, unknown>>,
  skillRows: Array<Record<string, unknown>> = [],
) {
  let selectCount = 0;
  const select = vi.fn(() => {
    const index = selectCount++;
    const rows = index === 0 ? profileRows : skillRows;
    const query = {
      from: vi.fn(() => query),
      innerJoin: vi.fn(() => query),
      leftJoin: vi.fn(() => query),
      where: vi.fn(() => index === 0 ? query : Promise.resolve(rows)),
      limit: vi.fn(async () => rows),
    };
    return query;
  });
  return { db: { select } as unknown as KarbanDatabase, select };
}

describe('PublicCandidatesController', () => {
  it('validates public profile identifiers and applies a public-route throttle', () => {
    const handler = Object.getOwnPropertyDescriptor(PublicCandidatesController.prototype, 'getPublicProfile')?.value;
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(30);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });

  it('returns only consented public profile fields and active skills', async () => {
    const harness = createPublicProfileHarness([
      {
        fullName: 'کارجوی نمونه',
        headline: 'توسعه‌دهنده نرم‌افزار',
        bio: 'توضیح حرفه‌ای',
        city: 'لاهیجان',
        province: 'گیلان',
        experienceYears: 4,
      },
    ], [
      { id: 'skill-1', name: 'TypeScript', proficiency: 'advanced', yearsExperience: 3 },
    ]);
    const service = new CandidatesService(harness.db);
    const controller = new PublicCandidatesController(service);

    await expect(controller.getPublicProfile('00000000-0000-4000-8000-000000000001')).resolves.toEqual({
      fullName: 'کارجوی نمونه',
      headline: 'توسعه‌دهنده نرم‌افزار',
      bio: 'توضیح حرفه‌ای',
      city: 'لاهیجان',
      province: 'گیلان',
      experienceYears: 4,
      skills: [{ id: 'skill-1', name: 'TypeScript', proficiency: 'advanced', yearsExperience: 3 }],
    });
    expect(harness.select).toHaveBeenCalledTimes(2);
  });

  it('does not disclose private, moderated, or inactive profiles', async () => {
    const harness = createPublicProfileHarness([]);
    const service = new CandidatesService(harness.db);

    await expect(service.getPublicProfile('00000000-0000-4000-8000-000000000002'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.select).toHaveBeenCalledOnce();
  });
});
