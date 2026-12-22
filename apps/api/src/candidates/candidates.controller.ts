import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { SetSkillsDto } from './dto/set-skills.dto.js';
import { CandidatesService } from './candidates.service.js';
import { PrivateFilesService } from '../storage/private-files.service.js';
import { CreatePrivateUploadDto } from '../storage/dto/create-private-upload.dto.js';

@Controller('candidates/me')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('candidate')
export class CandidatesController {
  constructor(
    private readonly candidates: CandidatesService,
    private readonly privateFiles: PrivateFilesService,
  ) {}

  @Get()
  getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.candidates.getProfile(user.id);
  }

  @Patch()
  updateProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.candidates.updateProfile(user.id, dto);
  }

  @Post('resume/upload-intent')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  createResumeUpload(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreatePrivateUploadDto) {
    return this.privateFiles.createCandidateResumeUpload(user.id, dto);
  }

  @Post('resume/:id/complete')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  completeResumeUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.privateFiles.completeCandidateResumeUpload(user.id, id);
  }

  @Get('resume')
  getResume(@CurrentUser() user: AuthenticatedUser) {
    return this.privateFiles.getCandidateResume(user.id);
  }

  @Get('resume/:id/download')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  downloadResume(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.privateFiles.createCandidateResumeDownload(user.id, id);
  }

  @Put('skills')
  setSkills(@CurrentUser() user: AuthenticatedUser, @Body() dto: SetSkillsDto) {
    return this.candidates.setSkills(user.id, dto.skillIds);
  }
}
