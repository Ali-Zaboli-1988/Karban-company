import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { ROLES_KEY } from '../auth/roles.decorator.js';
import { AdminTaxonomyController } from './admin-taxonomy.controller.js';

describe('AdminTaxonomyController authorization metadata', () => {
  it('requires authenticated admin role for all taxonomy management routes', () => {
    expect(Reflect.getMetadata(ROLES_KEY, AdminTaxonomyController)).toEqual(['admin']);
    expect(Reflect.getMetadata(GUARDS_METADATA, AdminTaxonomyController)).toEqual([JwtAuthGuard, RolesGuard]);
  });
});
