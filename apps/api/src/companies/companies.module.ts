import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { CompaniesController } from './companies.controller.js';
import { CompaniesService } from './companies.service.js';
import { CompanyInvitationsService } from './company-invitations.service.js';
import { CompanyMembersService } from './company-members.service.js';

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [CompaniesController],
  providers: [CompaniesService, CompanyInvitationsService, CompanyMembersService],
  exports: [CompaniesService, CompanyInvitationsService, CompanyMembersService],
})
export class CompaniesModule {}
