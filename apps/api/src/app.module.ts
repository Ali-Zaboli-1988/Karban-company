import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import type { NextFunction, Request, Response } from 'express';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { CompaniesModule } from './companies/companies.module.js';
import { CandidatesModule } from './candidates/candidates.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { TaxonomyModule } from './taxonomy/taxonomy.module.js';
import { ApplicationsModule } from './applications/applications.module.js';
import { AdminModule } from './admin/admin.module.js';
import { RecoveryGovernanceRuntimeModule } from './admin/recovery-governance-runtime.module.js';
import { MessagingModule } from './messaging/messaging.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { SupportModule } from './support/support.module.js';
import { StorageModule } from './storage/storage.module.js';
import { SavedSearchesModule } from './saved-searches/saved-searches.module.js';
import { RedisRateLimitModule } from './rate-limit/redis.module.js';
import { RedisThrottlerStorage } from './rate-limit/redis-throttler.storage.js';
import { validateEnvironment } from './config/validate-environment.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      envFilePath: ['../../.env', '.env'],
      validate: validateEnvironment,
    }),
    RedisRateLimitModule,
    ThrottlerModule.forRootAsync({
      imports: [RedisRateLimitModule],
      inject: [ConfigService, RedisThrottlerStorage],
      useFactory: (config: ConfigService, storage: RedisThrottlerStorage) => ({
        throttlers: [{ ttl: 60_000, limit: 100 }],
        ...(storage.isConfigured() ? { storage } : {}),
      }),
    }),
    DatabaseModule,
    AuthModule,
    CompaniesModule,
    CandidatesModule,
    JobsModule,
    TaxonomyModule,
    ApplicationsModule,
    AdminModule,
    RecoveryGovernanceRuntimeModule,
    MessagingModule,
    NotificationsModule,
    ReportsModule,
    SupportModule,
    StorageModule,
    SavedSearchesModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'no-store');
        next();
      })
      .forRoutes('*');
  }
}
