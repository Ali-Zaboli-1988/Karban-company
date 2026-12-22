import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { auditLogs, notifications, supportTicketMessages, supportTickets, users } from '../database/schema.js';
import type { CreateTicketDto } from './dto/create-ticket.dto.js';
import type { CreateTicketMessageDto } from './dto/create-ticket-message.dto.js';

type StaffRole = 'admin' | 'support';
type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed';
type Transaction = Parameters<Parameters<KarbanDatabase['transaction']>[0]>[0];

@Injectable()
export class SupportService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async create(userId: string, input: CreateTicketDto, ipAddress?: string) {
    const subject = input.subject.normalize('NFKC').trim();
    if (!subject || subject.length < 3 || subject.length > 180 || Array.from(subject).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
      throw new BadRequestException('عنوان تیکت معتبر نیست.');
    }
    const body = this.normalizeBody(input.body);
    if (body.length < 10) throw new BadRequestException('شرح تیکت باید حداقل ۱۰ کاراکتر باشد.');
    return this.db.transaction(async (tx) => {
      const [ticket] = await tx.insert(supportTickets).values({
        userId,
        subject,
        body,
        priority: input.priority ?? 'normal',
      }).returning({
        id: supportTickets.id,
        subject: supportTickets.subject,
        status: supportTickets.status,
        priority: supportTickets.priority,
        createdAt: supportTickets.createdAt,
      });
      if (!ticket) throw new ConflictException('ثبت تیکت انجام نشد.');
      await tx.insert(supportTicketMessages).values({
        ticketId: ticket.id,
        authorUserId: userId,
        authorType: 'customer',
        body,
      });
      await this.writeAudit(tx, userId, 'support_ticket.created', ticket.id, { priority: ticket.priority }, ipAddress);
      return ticket;
    });
  }

  async mine(userId: string) {
    return this.db.select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      status: supportTickets.status,
      priority: supportTickets.priority,
      createdAt: supportTickets.createdAt,
      updatedAt: supportTickets.updatedAt,
    }).from(supportTickets).where(eq(supportTickets.userId, userId))
      .orderBy(desc(supportTickets.updatedAt), desc(supportTickets.createdAt))
      .limit(100);
  }

  async getMessagesForOwner(userId: string, ticketId: string) {
    const [ticket] = await this.db.select({ id: supportTickets.id }).from(supportTickets).where(and(
      eq(supportTickets.id, ticketId),
      eq(supportTickets.userId, userId),
    )).limit(1);
    if (!ticket) throw new NotFoundException('تیکت پیدا نشد.');
    return this.listMessages(ticketId);
  }

  async replyAsCustomer(userId: string, ticketId: string, input: CreateTicketMessageDto, ipAddress?: string) {
    const body = this.normalizeBody(input.body);
    return this.db.transaction(async (tx) => {
      const [ticket] = await tx.select().from(supportTickets).where(and(
        eq(supportTickets.id, ticketId),
        eq(supportTickets.userId, userId),
      )).for('update').limit(1);
      if (!ticket) throw new NotFoundException('تیکت پیدا نشد.');
      if (ticket.status === 'closed') throw new ConflictException('تیکت بسته شده است؛ برای پیگیری جدید تیکت تازه‌ای ثبت کنید.');

      const [message] = await tx.insert(supportTicketMessages).values({
        ticketId,
        authorUserId: userId,
        authorType: 'customer',
        body,
      }).returning({ id: supportTicketMessages.id, ticketId: supportTicketMessages.ticketId });
      if (!message) throw new ConflictException('ثبت پیام انجام نشد.');

      await tx.update(supportTickets).set({
        status: ticket.status === 'resolved' ? 'open' : ticket.status,
        updatedAt: new Date(),
      }).where(eq(supportTickets.id, ticketId));

      if (ticket.assignedToUserId) {
        await tx.insert(notifications).values({
          userId: ticket.assignedToUserId,
          type: 'support_ticket_customer_reply',
          title: 'پاسخ جدید کاربر',
          body: `کاربر به تیکت «${ticket.subject}» پاسخ داد.`,
          data: { ticketId },
        });
      }
      await this.writeAudit(tx, userId, 'support_ticket.customer_reply', ticketId, {
        messageId: message.id,
        bodyLength: body.length,
        reopened: ticket.status === 'resolved',
      }, ipAddress);
      return message;
    });
  }

  async listQueue(staffId: string, role: StaffRole) {
    const assignedUsers = alias(users, 'assigned_support_users');
    const filters = [inArray(supportTickets.status, ['open', 'in_progress'])];
    if (role === 'support') {
      filters.push(or(isNull(supportTickets.assignedToUserId), eq(supportTickets.assignedToUserId, staffId))!);
    }
    return this.db.select({
      id: supportTickets.id,
      subject: supportTickets.subject,
      status: supportTickets.status,
      priority: supportTickets.priority,
      createdAt: supportTickets.createdAt,
      updatedAt: supportTickets.updatedAt,
      userEmail: users.email,
      assignedToUserId: supportTickets.assignedToUserId,
      assignedToEmail: assignedUsers.email,
    }).from(supportTickets)
      .innerJoin(users, eq(supportTickets.userId, users.id))
      .leftJoin(assignedUsers, eq(supportTickets.assignedToUserId, assignedUsers.id))
      .where(and(...filters))
      .orderBy(asc(supportTickets.priority), asc(supportTickets.createdAt))
      .limit(100);
  }

  async getMessagesForStaff(staffId: string, role: StaffRole, ticketId: string) {
    const [ticket] = await this.db.select({
      id: supportTickets.id,
      status: supportTickets.status,
      assignedToUserId: supportTickets.assignedToUserId,
    }).from(supportTickets).where(eq(supportTickets.id, ticketId)).limit(1);
    if (!ticket) throw new NotFoundException('تیکت پیدا نشد.');
    if (role === 'support' && ticket.assignedToUserId && ticket.assignedToUserId !== staffId) {
      throw new NotFoundException('تیکت پیدا نشد.');
    }
    if (role === 'support' && ticket.status !== 'open' && ticket.status !== 'in_progress' && ticket.assignedToUserId !== staffId) {
      throw new NotFoundException('تیکت پیدا نشد.');
    }
    return this.listMessages(ticketId);
  }

  async claimTicket(staffId: string, role: StaffRole, ticketId: string, ipAddress?: string) {
    return this.db.transaction(async (tx) => {
      const ticket = await this.lockTicket(tx, ticketId);
      if (role === 'support' && ticket.assignedToUserId && ticket.assignedToUserId !== staffId) {
        throw new NotFoundException('تیکت پیدا نشد.');
      }
      if (role === 'support' && ticket.status !== 'open' && ticket.status !== 'in_progress' && ticket.assignedToUserId !== staffId) {
        throw new NotFoundException('تیکت پیدا نشد.');
      }
      if (ticket.status !== 'open' && ticket.status !== 'in_progress') {
        throw new ConflictException('این تیکت در صف فعال پشتیبانی نیست.');
      }
      if (ticket.assignedToUserId && ticket.assignedToUserId !== staffId && role !== 'admin') {
        throw new ConflictException('این تیکت به کارشناس دیگری تخصیص داده شده است.');
      }
      if (ticket.assignedToUserId === staffId && ticket.status === 'in_progress') {
        return { id: ticketId, assignedToUserId: staffId, status: ticket.status };
      }
      const nextStatus = ticket.status === 'open' ? 'in_progress' : ticket.status;
      const [updated] = await tx.update(supportTickets).set({
        assignedToUserId: staffId,
        status: nextStatus,
        updatedAt: new Date(),
      }).where(eq(supportTickets.id, ticketId)).returning({ id: supportTickets.id });
      if (!updated) throw new ConflictException('تخصیص تیکت هم‌زمان تغییر کرده است.');
      await this.writeAudit(tx, staffId, 'support_ticket.claimed', ticketId, {
        previousAssigneeId: ticket.assignedToUserId,
        assignedToUserId: staffId,
        role,
      }, ipAddress);
      return { id: ticketId, assignedToUserId: staffId, status: nextStatus };
    });
  }

  async replyAsStaff(staffId: string, role: StaffRole, ticketId: string, input: CreateTicketMessageDto, ipAddress?: string) {
    const body = this.normalizeBody(input.body);
    return this.db.transaction(async (tx) => {
      const ticket = await this.lockTicket(tx, ticketId);
      if (role === 'support' && ticket.assignedToUserId && ticket.assignedToUserId !== staffId) {
        throw new NotFoundException('تیکت پیدا نشد.');
      }
      if (role === 'support' && ticket.status !== 'open' && ticket.status !== 'in_progress' && ticket.assignedToUserId !== staffId) {
        throw new NotFoundException('تیکت پیدا نشد.');
      }
      if (ticket.status !== 'open' && ticket.status !== 'in_progress') {
        throw new ConflictException('برای این تیکت امکان پاسخ‌گویی وجود ندارد.');
      }
      if (ticket.assignedToUserId !== staffId) {
        throw new ConflictException('برای پاسخ‌گویی ابتدا باید تیکت به شما تخصیص داده شود.');
      }
      const [message] = await tx.insert(supportTicketMessages).values({
        ticketId,
        authorUserId: staffId,
        authorType: role,
        body,
      }).returning({ id: supportTicketMessages.id, ticketId: supportTicketMessages.ticketId });
      if (!message) throw new ConflictException('ثبت پاسخ انجام نشد.');
      await tx.update(supportTickets).set({ status: 'in_progress', updatedAt: new Date() })
        .where(eq(supportTickets.id, ticketId));
      await tx.insert(notifications).values({
        userId: ticket.userId,
        type: 'support_ticket_reply',
        title: 'پاسخ جدید پشتیبانی',
        body: `به تیکت «${ticket.subject}» پاسخ داده شد.`,
        data: { ticketId },
      });
      await this.writeAudit(tx, staffId, 'support_ticket.staff_reply', ticketId, {
        messageId: message.id,
        authorType: role,
        bodyLength: body.length,
      }, ipAddress);
      return message;
    });
  }

  async updateStatus(staffId: string, role: StaffRole, ticketId: string, status: TicketStatus, ipAddress?: string) {
    return this.db.transaction(async (tx) => {
      const ticket = await this.lockTicket(tx, ticketId);
      if (role === 'support' && ticket.assignedToUserId && ticket.assignedToUserId !== staffId) {
        throw new NotFoundException('تیکت پیدا نشد.');
      }
      if (role === 'support' && ticket.status !== 'open' && ticket.status !== 'in_progress' && ticket.assignedToUserId !== staffId) {
        throw new NotFoundException('تیکت پیدا نشد.');
      }
      if (ticket.assignedToUserId !== staffId && role !== 'admin') {
        throw new ConflictException('برای تغییر وضعیت ابتدا باید تیکت به شما تخصیص داده شود.');
      }
      if (ticket.status === 'closed' && status !== 'closed' && role !== 'admin') {
        throw new ConflictException('فقط مدیر می‌تواند تیکت بسته‌شده را دوباره باز کند.');
      }
      if (ticket.status === status) return { id: ticketId, status };
      const [updated] = await tx.update(supportTickets).set({
        status,
        assignedToUserId: ticket.assignedToUserId ?? staffId,
        updatedAt: new Date(),
      }).where(eq(supportTickets.id, ticketId)).returning({ id: supportTickets.id });
      if (!updated) throw new ConflictException('تغییر وضعیت هم‌زمان انجام شده است.');
      if (status === 'resolved' || status === 'closed') {
        await tx.insert(notifications).values({
          userId: ticket.userId,
          type: 'support_ticket_status',
          title: status === 'resolved' ? 'تیکت شما حل شد' : 'تیکت شما بسته شد',
          body: `وضعیت تیکت «${ticket.subject}» تغییر کرد.`,
          data: { ticketId, status },
        });
      }
      await this.writeAudit(tx, staffId, 'support_ticket.status_changed', ticketId, {
        previousStatus: ticket.status,
        status,
        role,
      }, ipAddress);
      return { id: ticketId, status };
    });
  }

  private async listMessages(ticketId: string) {
    const rows = await this.db.select({
      id: supportTicketMessages.id,
      authorUserId: supportTicketMessages.authorUserId,
      authorType: supportTicketMessages.authorType,
      body: supportTicketMessages.body,
      createdAt: supportTicketMessages.createdAt,
    }).from(supportTicketMessages)
      .where(eq(supportTicketMessages.ticketId, ticketId))
      .orderBy(desc(supportTicketMessages.createdAt), desc(supportTicketMessages.id))
      .limit(200);
    return rows.reverse();
  }

  private async lockTicket(tx: Transaction, ticketId: string) {
    const [ticket] = await tx.select().from(supportTickets)
      .where(eq(supportTickets.id, ticketId)).for('update').limit(1);
    if (!ticket) throw new NotFoundException('تیکت پیدا نشد.');
    return ticket;
  }

  private async writeAudit(
    tx: Transaction,
    actorUserId: string,
    action: string,
    ticketId: string,
    metadata: Record<string, unknown>,
    ipAddress?: string,
  ) {
    await tx.insert(auditLogs).values({
      actorUserId,
      action,
      entityType: 'support_ticket',
      entityId: ticketId,
      metadata,
      ipAddress: ipAddress ?? null,
    });
  }

  private normalizeBody(value: string): string {
    const body = value.normalize('NFKC').trim();
    const hasInvalidControl = Array.from(body).some((character) => {
      const code = character.charCodeAt(0);
      return code === 0 || (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
    });
    if (!body || body.length > 5000 || hasInvalidControl) throw new BadRequestException('متن پیام معتبر نیست.');
    return body;
  }
}
