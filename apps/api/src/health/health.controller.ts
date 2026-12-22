import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { ConfigService } from '@nestjs/config';
import { FILE_SCANNER, type FileScanner } from '../storage/file-scanner.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';

@Controller('health')
export class HealthController {
  private publicStatusCache?: { value: { status: 'operational' | 'degraded'; checkedAt: string }; expiresAt: number };
  private publicStatusInFlight?: Promise<{ status: 'operational' | 'degraded'; checkedAt: string }>;

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly config: ConfigService,
    private readonly storage: S3StorageService,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
    private readonly redis: RedisThrottlerStorage,
  ) {}

  @Get()
  getHealth(): { status: string; service: string } {
    return { status: 'ok', service: 'karban-api' };
  }

  @Get('status')
  async getPublicStatus(): Promise<{ status: 'operational' | 'degraded'; checkedAt: string }> {
    const now = Date.now();
    if (this.publicStatusCache && this.publicStatusCache.expiresAt > now) return this.publicStatusCache.value;
    if (this.publicStatusInFlight) return this.publicStatusInFlight;
    const check = (async () => {
      let status: 'operational' | 'degraded' = 'operational';
      try {
        await this.getReadiness();
      } catch {
        status = 'degraded';
      }
      const value = { status, checkedAt: new Date().toISOString() };
      this.publicStatusCache = { value, expiresAt: Date.now() + 30_000 };
      return value;
    })();
    this.publicStatusInFlight = check;
    try {
      return await check;
    } finally {
      this.publicStatusInFlight = undefined;
    }
  }

  @Get('ready')
  async getReadiness(): Promise<{ status: 'ready' }> {
    try {
      await this.db.execute(sql`SELECT 1`);
    } catch {
      throw new ServiceUnavailableException('Service dependencies are unavailable.');
    }
    if (this.config.get<string>('NODE_ENV') !== 'production') {
      return { status: 'ready' };
    }
    if (!this.storage.isConfigured() || !this.scanner.isConfigured() || !this.redis.isConfigured()) {
      throw new ServiceUnavailableException('Service dependencies are unavailable.');
    }
    try {
      await Promise.all([
        this.storage.checkConnection(),
        this.scanner.checkConnection(),
        this.redis.checkConnection(),
      ]);
    } catch {
      throw new ServiceUnavailableException('Service dependencies are unavailable.');
    }
    return { status: 'ready' };
  }
}
