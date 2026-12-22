import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { CreateJobDto } from './dto/create-job.dto.js';
import { ListJobsDto } from './dto/list-jobs.dto.js';
import { JobsService } from './jobs.service.js';

class ApplyJobDto {
  @IsOptional() @IsString() @MaxLength(5000)
  coverLetter?: string;
}

@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  list(@Query() query: ListJobsDto) {
    return this.jobs.list(query);
  }

  @Get('recommended')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('candidate')
  recommended(@CurrentUser() user: AuthenticatedUser) {
    return this.jobs.recommended(user.id);
  }

  @Get('saved')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('candidate')
  saved(@CurrentUser() user: AuthenticatedUser) {
    return this.jobs.saved(user.id);
  }

  @Get('mine')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('employer')
  mine(@CurrentUser() user: AuthenticatedUser) {
    return this.jobs.mine(user.id);
  }

  @Get(':slug')
  getBySlug(@Param('slug') slug: string) {
    return this.jobs.getBySlug(slug);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('employer')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateJobDto) {
    return this.jobs.create(user.id, dto);
  }

  @Post(':id/applications')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('candidate')
  apply(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @Body() dto: ApplyJobDto) {
    return this.jobs.apply(user.id, id, dto.coverLetter);
  }

  @Post(':id/save')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('candidate')
  save(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.jobs.save(user.id, id);
  }

  @Delete(':id/save')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('candidate')
  unsave(@CurrentUser() user: AuthenticatedUser, @Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.jobs.unsave(user.id, id);
  }
}
