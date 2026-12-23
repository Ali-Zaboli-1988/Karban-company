import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, eq, isNull, or } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { candidateProfiles, candidateSkills, categories, skills, userRoles, users } from '../database/schema.js';
import type { UpdateProfileDto } from './dto/update-profile.dto.js';
import { findSelectableSkills } from '../taxonomy/selectable-skills.js';

@Injectable()
export class CandidatesService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async getProfile(userId: string) {
    const [profile] = await this.db.select({
      userId: candidateProfiles.userId,
      fullName: candidateProfiles.fullName,
      headline: candidateProfiles.headline,
      bio: candidateProfiles.bio,
      city: candidateProfiles.city,
      province: candidateProfiles.province,
      experienceYears: candidateProfiles.experienceYears,
      expectedSalaryMinRial: candidateProfiles.expectedSalaryMinRial,
      expectedSalaryMaxRial: candidateProfiles.expectedSalaryMaxRial,
      shareResumeWithEmployers: candidateProfiles.shareResumeWithEmployers,
      isPublic: candidateProfiles.isPublic,
      createdAt: candidateProfiles.createdAt,
      updatedAt: candidateProfiles.updatedAt,
    }).from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).limit(1);
    if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
    const skillRows = await this.db.select({
      id: skills.id,
      name: skills.name,
      proficiency: candidateSkills.proficiency,
      yearsExperience: candidateSkills.yearsExperience,
    }).from(candidateSkills)
      .innerJoin(skills, eq(candidateSkills.skillId, skills.id))
      .where(eq(candidateSkills.candidateId, userId));
    return { ...profile, skills: skillRows };
  }

  async getPublicProfile(userId: string) {
    const [profile] = await this.db.select({
      fullName: candidateProfiles.fullName,
      headline: candidateProfiles.headline,
      bio: candidateProfiles.bio,
      city: candidateProfiles.city,
      province: candidateProfiles.province,
      experienceYears: candidateProfiles.experienceYears,
    }).from(candidateProfiles)
      .innerJoin(users, eq(users.id, candidateProfiles.userId))
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .where(and(
        eq(candidateProfiles.userId, userId),
        eq(candidateProfiles.isPublic, true),
        isNull(candidateProfiles.moderationHiddenAt),
        eq(users.status, 'active'),
        eq(userRoles.role, 'candidate'),
      ))
      .limit(1);

    if (!profile) throw new NotFoundException('پروفایل عمومی کارجو پیدا نشد.');

    const skillRows = await this.db.select({
      id: skills.id,
      name: skills.name,
      proficiency: candidateSkills.proficiency,
      yearsExperience: candidateSkills.yearsExperience,
    }).from(candidateSkills)
      .innerJoin(skills, eq(candidateSkills.skillId, skills.id))
      .leftJoin(categories, eq(skills.categoryId, categories.id))
      .where(and(
        eq(candidateSkills.candidateId, userId),
        eq(skills.isActive, true),
        or(isNull(skills.categoryId), eq(categories.isActive, true)),
      ));

    return { ...profile, skills: skillRows };
  }

  async updateProfile(userId: string, input: UpdateProfileDto) {
    await this.db.transaction(async (tx) => {
      // Serialize profile edits with moderation actions so a concurrent update cannot republish hidden content.
      const [current] = await tx.select({
        expectedSalaryMinRial: candidateProfiles.expectedSalaryMinRial,
        expectedSalaryMaxRial: candidateProfiles.expectedSalaryMaxRial,
        moderationHiddenAt: candidateProfiles.moderationHiddenAt,
      }).from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).for('update').limit(1);
      if (!current) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
      if (input.isPublic === true && current.moderationHiddenAt) {
        throw new ConflictException('نمایش عمومی پروفایل به‌دلیل بررسی نظارتی محدود شده است؛ برای اعتراض از مسیر گزارش‌ها اقدام کنید.');
      }
      const nextMin = input.expectedSalaryMinRial !== undefined ? input.expectedSalaryMinRial : current.expectedSalaryMinRial;
      const nextMax = input.expectedSalaryMaxRial !== undefined ? input.expectedSalaryMaxRial : current.expectedSalaryMaxRial;
      if (nextMin !== null && nextMax !== null && nextMax < nextMin) {
        throw new BadRequestException('حداکثر حقوق نمی‌تواند کمتر از حداقل حقوق باشد.');
      }
      const [updated] = await tx.update(candidateProfiles).set({
        ...(input.fullName !== undefined ? { fullName: input.fullName.trim() } : {}),
        ...(input.headline !== undefined ? { headline: input.headline.trim() } : {}),
        ...(input.bio !== undefined ? { bio: input.bio.trim() } : {}),
        ...(input.city !== undefined ? { city: input.city.trim() } : {}),
        ...(input.province !== undefined ? { province: input.province.trim() } : {}),
        ...(input.experienceYears !== undefined ? { experienceYears: input.experienceYears } : {}),
        ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
        ...(input.shareResumeWithEmployers !== undefined ? { shareResumeWithEmployers: input.shareResumeWithEmployers } : {}),
        ...(input.expectedSalaryMinRial !== undefined ? { expectedSalaryMinRial: input.expectedSalaryMinRial } : {}),
        ...(input.expectedSalaryMaxRial !== undefined ? { expectedSalaryMaxRial: input.expectedSalaryMaxRial } : {}),
        updatedAt: new Date(),
      }).where(eq(candidateProfiles.userId, userId)).returning({ userId: candidateProfiles.userId });
      if (!updated) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
    });
    return this.getProfile(userId);
  }

  async setSkills(userId: string, skillIds: string[]) {
    await this.db.transaction(async (tx) => {
      const [profile] = await tx.select({ userId: candidateProfiles.userId })
        .from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).for('update').limit(1);
      if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
      if (skillIds.length) {
        const rows = await findSelectableSkills(tx, skillIds);
        if (rows.length !== skillIds.length) throw new BadRequestException('یک یا چند مهارت معتبر نیستند.');
      }
      await tx.delete(candidateSkills).where(eq(candidateSkills.candidateId, userId));
      if (skillIds.length) {
        await tx.insert(candidateSkills).values(skillIds.map((skillId) => ({
          candidateId: userId,
          skillId,
          proficiency: 'intermediate',
        })));
      }
    });
    return this.getProfile(userId);
  }
}
