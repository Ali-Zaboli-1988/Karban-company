import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { AdminService } from './admin.service.js';
import { ReviewJobDto } from './dto/review-job.dto.js';
import { ReviewCompanyDto } from './dto/review-company.dto.js';
import { UpdateTicketDto } from './dto/update-ticket.dto.js';
import { UpdateReportDto } from './dto/update-report.dto.js';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('overview')
  overview() { return this.admin.overview(); }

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

  @Get('support/tickets')
  @Roles('admin', 'support')
  supportTickets() { return this.admin.listSupportTickets(); }

  @Patch('support/tickets/:id')
  @Roles('admin', 'support')
  updateSupportTicket(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: UpdateTicketDto) {
    return this.admin.updateSupportTicket(user.id, id, dto.status);
  }

  @Get('reports')
  reports() { return this.admin.listReports(); }

  @Patch('reports/:id')
  updateReport(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: UpdateReportDto) {
    return this.admin.updateReport(user.id, id, dto.status);
  }
}
