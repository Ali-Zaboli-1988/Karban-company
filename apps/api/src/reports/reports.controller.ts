import { Body, Controller, Get, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { AllowSuspended } from '../auth/allow-suspended.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CreateReportDto } from './dto/create-report.dto.js';
import { CreateAppealDto } from './dto/create-appeal.dto.js';
import { ReportsService } from './reports.service.js';

@Controller('reports')
@UseGuards(JwtAuthGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('appealable/me')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @AllowSuspended()
  listAppealableReports(@CurrentUser() user: AuthenticatedUser) {
    return this.reports.listAppealableReports(user.id);
  }

  @Get(':id/appeals/me')
  @AllowSuspended()
  getMyAppeal(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.reports.getMyAppeal(user.id, id);
  }

  @Post(':id/appeals')
  @AllowSuspended()
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  createAppeal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: CreateAppealDto,
  ) {
    return this.reports.createAppeal(user.id, id, dto);
  }

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateReportDto) {
    return this.reports.create(user.id, dto);
  }
}
