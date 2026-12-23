import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../src/database/schema.js';
import { CandidatesService } from '../src/candidates/candidates.service.js';
import type { KarbanDatabase } from '../src/database/database.module.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required for the public candidate profile integration test.');

const pool = new Pool({ connectionString, max: 2, connectionTimeoutMillis: 5_000 });
const db = drizzle(pool, { schema });
const userId = randomUUID();
const categoryId = randomUUID();
const skillId = randomUUID();
const email = `public-profile-${userId}@example.invalid`;
const service = new CandidatesService(db as KarbanDatabase);

async function expectNotFound(): Promise<void> {
  await assert.rejects(
    service.getPublicProfile(userId),
    (error: unknown) => error instanceof NotFoundException,
  );
}

try {
  await db.insert(schema.users).values({
    id: userId,
    email,
    passwordHash: 'integration-test-only-hash',
    role: 'candidate',
    status: 'active',
  });
  await db.insert(schema.userRoles).values({ userId, role: 'candidate' });
  await db.insert(schema.candidateProfiles).values({
    userId,
    fullName: 'کارجوی آزمون',
    headline: 'توسعه‌دهنده',
    bio: 'معرفی عمومی',
    city: 'تهران',
    province: 'تهران',
    experienceYears: 5,
    expectedSalaryMinRial: 500_000_000,
    expectedSalaryMaxRial: 700_000_000,
    resumeObjectKey: 'private/test-resume.pdf',
    shareResumeWithEmployers: false,
    isPublic: true,
  });
  await db.insert(schema.categories).values({ id: categoryId, name: `آزمون ${categoryId}`, slug: `test-${categoryId}` });
  await db.insert(schema.skills).values({
    id: skillId,
    name: 'مهارت آزمون',
    normalizedName: `test-${skillId}`,
    categoryId,
    isActive: true,
  });
  await db.insert(schema.candidateSkills).values({
    candidateId: userId,
    skillId,
    proficiency: 'advanced',
    yearsExperience: 3,
  });

  const visible = await service.getPublicProfile(userId);
  assert.equal(visible.fullName, 'کارجوی آزمون');
  assert.equal(visible.skills.length, 1);
  assert.deepEqual(Object.keys(visible).sort(), [
    'bio', 'city', 'experienceYears', 'fullName', 'headline', 'province', 'skills',
  ]);
  assert.deepEqual(Object.keys(visible.skills[0]!).sort(), ['id', 'name', 'proficiency', 'yearsExperience']);

  await db.update(schema.categories).set({ isActive: false }).where(eq(schema.categories.id, categoryId));
  const withoutInactiveSkill = await service.getPublicProfile(userId);
  assert.equal(withoutInactiveSkill.skills.length, 0);

  await db.update(schema.candidateProfiles).set({ isPublic: false }).where(eq(schema.candidateProfiles.userId, userId));
  await expectNotFound();

  await db.update(schema.candidateProfiles).set({ isPublic: true, moderationHiddenAt: new Date() })
    .where(eq(schema.candidateProfiles.userId, userId));
  await expectNotFound();

  await db.update(schema.candidateProfiles).set({ moderationHiddenAt: null })
    .where(eq(schema.candidateProfiles.userId, userId));
  await db.update(schema.users).set({ status: 'suspended' }).where(eq(schema.users.id, userId));
  await expectNotFound();

  process.stdout.write('Public candidate profile PostgreSQL integration test passed.\n');
} finally {
  await db.delete(schema.users).where(eq(schema.users.id, userId)).catch(() => undefined);
  await db.delete(schema.skills).where(eq(schema.skills.id, skillId)).catch(() => undefined);
  await db.delete(schema.categories).where(eq(schema.categories.id, categoryId)).catch(() => undefined);
  await pool.end();
}
