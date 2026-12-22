import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { ApplicationsController } from './applications.controller.js';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';
import { ApplicationsService } from './applications.service.js';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [ApplicationsController, AppointmentsController],
  providers: [ApplicationsService, AppointmentsService],
})
export class ApplicationsModule {}
