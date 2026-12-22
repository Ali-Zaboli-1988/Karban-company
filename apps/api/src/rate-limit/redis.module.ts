import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';
import { RATE_LIMIT_REDIS } from './redis.constants.js';

class RedisClientShutdown implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisClientShutdown.name);

  constructor(private readonly redis: Redis | undefined) {}

  async onApplicationShutdown(): Promise<void> {
    if (!this.redis) return;
    try {
      await this.redis.quit();
    } catch {
      this.logger.warn('Redis connection did not close cleanly; forcing disconnect.');
      this.redis.disconnect();
    }
  }
}

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: RATE_LIMIT_REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis | undefined => {
        const url = config.get<string>('REDIS_URL')?.trim();
        if (!url) return undefined;
        return new Redis(url, {
          lazyConnect: true,
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          connectTimeout: 5_000,
          retryStrategy: (attempt: number) => attempt <= 3 ? attempt * 250 : null,
        });
      },
    },
    {
      provide: RedisClientShutdown,
      inject: [RATE_LIMIT_REDIS],
      useFactory: (redis: Redis | undefined) => new RedisClientShutdown(redis),
    },
    RedisThrottlerStorage,
  ],
  exports: [RATE_LIMIT_REDIS, RedisThrottlerStorage],
})
export class RedisRateLimitModule {}
