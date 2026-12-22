import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { ConfigService } from '@nestjs/config';
import { FILE_SCANNER, type FileScanner } from '../storage/file-scanner.js';
import { S3StorageService } from '../storage/s3-storage.service.js';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly config: ConfigService,
    private readonly storage: S3StorageService,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
  ) {}

  @Get()
  getHealth(): { status: string; service: string } {
    return { status: 'ok', service: 'karban-api' };
  }

  @Get('ready')
  async getReadiness(): Promise<{ status: string; database: string; privateStorage?: string; malwareScanner?: string }> {
    try {
      await this.db.execute(sql`SELECT 1`);
    } catch {
      throw new ServiceUnavailableException('Database is unavailable.');
    }
    if (this.config.get<string>('NODE_ENV') !== 'production') {
      return { status: 'ready', database: 'ok' };
    }
    if (!this.storage.isConfigured() || !this.scanner.isConfigured()) {
      throw new ServiceUnavailableException('Private storage or malware scanner is not configured.');
    }
    try {
      await Promise.all([
        this.storage.checkConnection(),
        this.scanner.checkConnection(),
      ]);
    } catch {
      throw new ServiceUnavailableException('Private storage or malware scanner is unavailable.');
    }
    return { status: 'ready', database: 'ok', privateStorage: 'ok', malwareScanner: 'ok' };
  }
}
