import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { TaxonomyController } from './taxonomy.controller.js';
import { AdminTaxonomyController } from './admin-taxonomy.controller.js';
import { TaxonomyAdminService } from './taxonomy-admin.service.js';

@Module({
  imports: [AuthModule],
  controllers: [TaxonomyController, AdminTaxonomyController],
  providers: [TaxonomyAdminService],
})
export class TaxonomyModule {}
