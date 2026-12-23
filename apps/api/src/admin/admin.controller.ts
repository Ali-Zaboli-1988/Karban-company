import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { AdminService } from './admin.service.js';
import { ReviewJobDto } from './dto/review-job.dto.js';
import { ReviewCompanyDto } from './dto/review-company.dto.js';
import { UpdateReportDto } from './dto/update-report.dto.js';
import { ReviewAppealDto } from './dto/review-appeal.dto.js';
import { UpdateAdminCandidateProfileDto } from './dto/update-admin-candidate-profile.dto.js';
import { AdminResumeAccessDto } from './dto/admin-resume-access.dto.js';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('overview')
  overview() { return this.admin.overview(); }

  @Get('candidates')
  candidates(
    @Query('search') search = '',
    @Query('limit') limit = '25',
    @Query('offset') offset = '0',
  ) {
    return this.admin.listCandidateProfiles(search, Number(limit), Number(offset));
  }

  @Get('candidates/:id')
  candidateProfile(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.admin.getCandidateProfile(id);
  }

  @Patch('candidates/:id')
  updateCandidateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateAdminCandidateProfileDto,
    @Req() request: Request,
  ) {
    return this.admin.updateCandidateProfile(user.id, id, dto, request.ip);
  }

  @Get('jobs/pending')
  pendingJobs() { return this.admin.pendingJobs(); }

  @Patch('jobs/:id/review')
  reviewJob(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: ReviewJobDto, @Req() request: Request) {
    return this.admin.reviewJob(user.id, id, dto, request.ip);
  }

  @Get('companies/pending')
  pendingCompanies() { return this.admin.pendingCompanies(); }

  @Get('companies/:id/documents')
  companyDocuments(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.admin.listCompanyDocuments(id);
  }

  @Get('company-documents/:id/download')
  companyDocumentDownload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.admin.companyDocumentDownload(user.id, id);
  }

  @Patch('companies/:id/review')
  reviewCompany(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: ReviewCompanyDto, @Req() request: Request) {
    return this.admin.reviewCompany(user.id, id, dto, request.ip);
  }

  @Get('reports')
  reports() { return this.admin.listReports(); }

  @Get('appeals')
  appeals() { return this.admin.listAppeals(); }

  @Patch('appeals/:id')
  reviewAppeal(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: ReviewAppealDto) {
    return this.admin.reviewAppeal(user.id, id, dto);
  }

  @Post('reports/:id/candidate-resume-access')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  candidateResumeAccess(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: AdminResumeAccessDto,
    @Req() request: Request,
  ) {
    return this.admin.candidateResumeAccess(user.id, id, dto.reason, request.ip);
  }

  @Patch('reports/:id')
  updateReport(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: UpdateReportDto) {
    return this.admin.updateReport(user.id, id, dto);
  }
}
