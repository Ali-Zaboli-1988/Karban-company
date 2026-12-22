import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';
import { JobsMaintenanceService } from './jobs-maintenance.service.js';

@Module({
  imports: [AuthModule],
  controllers: [JobsController],
  providers: [JobsService, JobsMaintenanceService],
  exports: [JobsService],
})
export class JobsModule {}
