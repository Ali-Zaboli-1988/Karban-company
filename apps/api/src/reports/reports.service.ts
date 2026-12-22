import { BadRequestException, Injectable } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { companies, jobs, reports } from '../database/schema.js';
import type { CreateReportDto } from './dto/create-report.dto.js';

@Injectable()
export class ReportsService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async create(userId: string, input: CreateReportDto) {
    if (!!input.jobId === !!input.companyId) {
      throw new BadRequestException('باید دقیقاً یک آگهی یا یک شرکت برای گزارش انتخاب شود.');
    }
    if (input.jobId) {
      const [job] = await this.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, input.jobId)).limit(1);
      if (!job) throw new BadRequestException('آگهی گزارش‌شده پیدا نشد.');
    }
    if (input.companyId) {
      const [company] = await this.db.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).limit(1);
      if (!company) throw new BadRequestException('شرکت گزارش‌شده پیدا نشد.');
    }
    const [report] = await this.db.insert(reports).values({
      reporterId: userId,
      jobId: input.jobId,
      companyId: input.companyId,
      reason: input.reason,
      details: input.details?.trim(),
    }).returning({ id: reports.id, status: reports.status, createdAt: reports.createdAt });
    return report;
  }
}
