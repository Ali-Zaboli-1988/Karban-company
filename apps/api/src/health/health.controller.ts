import { Controller, Get, Inject } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';

@Controller('health')
export class HealthController {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  @Get()
  getHealth(): { status: string; service: string } {
    return { status: 'ok', service: 'karban-api' };
  }

  @Get('ready')
  async getReadiness(): Promise<{ status: string; database: string }> {
    await this.db.execute(sql`SELECT 1`);
    return { status: 'ready', database: 'ok' };
  }
}
