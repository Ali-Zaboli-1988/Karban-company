import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CandidatesService } from './candidates.service.js';

@Controller('candidates')
export class PublicCandidatesController {
  constructor(private readonly candidates: CandidatesService) {}

  @Get(':id/public')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  getPublicProfile(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string) {
    return this.candidates.getPublicProfile(id);
  }
}
