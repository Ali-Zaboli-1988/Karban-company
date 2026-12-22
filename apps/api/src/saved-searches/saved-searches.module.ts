import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { SavedSearchesController } from './saved-searches.controller.js';
import { SavedSearchesMaintenanceService } from './saved-searches-maintenance.service.js';
import { SavedSearchesService } from './saved-searches.service.js';

@Module({
  imports: [AuthModule, JobsModule],
  controllers: [SavedSearchesController],
  providers: [SavedSearchesService, SavedSearchesMaintenanceService],
  exports: [SavedSearchesService],
})
export class SavedSearchesModule {}
