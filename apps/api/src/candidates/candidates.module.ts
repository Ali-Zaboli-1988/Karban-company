import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CandidatesController } from './candidates.controller.js';
import { PublicCandidatesController } from './public-candidates.controller.js';
import { CandidatesService } from './candidates.service.js';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [CandidatesController, PublicCandidatesController],
  providers: [CandidatesService],
})
export class CandidatesModule {}
