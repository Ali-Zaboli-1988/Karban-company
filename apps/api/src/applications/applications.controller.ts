import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { IsUUID } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { UpdateApplicationStatusDto } from './dto/update-application-status.dto.js';
import { ApplicationsService } from './applications.service.js';
import { PrivateFilesService } from '../storage/private-files.service.js';

class JobApplicationsQuery {
  @IsUUID('4')
  jobId!: string;
}

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
export class ApplicationsController {
  constructor(
    private readonly applications: ApplicationsService,
    private readonly privateFiles: PrivateFilesService,
  ) {}

  @Get('applications/me')
  @Roles('candidate')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.applications.mine(user.id);
  }

  @Get('employer/dashboard/stats')
  @Roles('employer')
  employerDashboardStats(@CurrentUser() user: AuthenticatedUser) {
    return this.applications.employerDashboardStats(user.id);
  }

  @Get('employer/applications')
  @Roles('employer')
  forJob(@CurrentUser() user: AuthenticatedUser, @Query() query: JobApplicationsQuery) {
    return this.applications.forJob(user.id, query.jobId);
  }

  @Get('employer/applications/:id/resume')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Roles('employer')
  resumeForApplication(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.privateFiles.createEmployerResumeDownload(user.id, id);
  }

  @Patch('applications/:id/status')
  @Roles('employer')
  updateStatus(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: UpdateApplicationStatusDto) {
    return this.applications.updateStatus(user.id, id, dto);
  }

  @Patch('applications/:id/withdraw')
  @Roles('candidate')
  withdraw(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.applications.withdraw(user.id, id);
  }
}
