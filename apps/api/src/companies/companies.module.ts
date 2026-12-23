import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';
import { CompanyInvitationsService } from './company-invitations.service.js';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [CompaniesController],
  providers: [CompaniesService, CompanyInvitationsService],
  exports: [CompaniesService, CompanyInvitationsService],
})
export class CompaniesModule {}
