import { Injectable } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { supportTickets } from '../database/schema.js';
import type { CreateTicketDto } from './dto/create-ticket.dto.js';

@Injectable()
export class SupportService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async create(userId: string, input: CreateTicketDto) {
    const [ticket] = await this.db.insert(supportTickets).values({
      userId,
      subject: input.subject.trim(),
      body: input.body.trim(),
      priority: input.priority ?? 'normal',
    }).returning({ id: supportTickets.id, status: supportTickets.status, createdAt: supportTickets.createdAt });
    return ticket;
  }

  async mine(userId: string) {
    return this.db.select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      status: supportTickets.status,
      priority: supportTickets.priority,
      createdAt: supportTickets.createdAt,
    }).from(supportTickets).where(eq(supportTickets.userId, userId))
      .orderBy(desc(supportTickets.createdAt));
  }
}
