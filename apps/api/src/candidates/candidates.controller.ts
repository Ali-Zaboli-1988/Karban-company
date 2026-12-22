import { Body, Controller, Get, Patch, Put, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { SetSkillsDto } from './dto/set-skills.dto.js';
import { CandidatesService } from './candidates.service.js';

@Controller('candidates/me')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('candidate')
export class CandidatesController {
  constructor(private readonly candidates: CandidatesService) {}

  @Get()
  getProfile(@CurrentUser() user: AuthenticatedUser) {
    return this.candidates.getProfile(user.id);
  }

  @Patch()
  updateProfile(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.candidates.updateProfile(user.id, dto);
  }

  @Put('skills')
  setSkills(@CurrentUser() user: AuthenticatedUser, @Body() dto: SetSkillsDto) {
    return this.candidates.setSkills(user.id, dto.skillIds);
  }
}
