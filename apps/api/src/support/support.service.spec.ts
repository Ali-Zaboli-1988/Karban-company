import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, notifications, supportTicketMessages, supportTickets } from '../database/schema.js';
import { SupportService } from './support.service.js';

type Row = Record<string, unknown>;

function createHarness(input: {
  selectRows?: Row[][];
  insertRows?: Row[][];
  updateRows?: Row[][];
} = {}) {
  const selectRows = [...(input.selectRows ?? [])];
  const insertRows = [...(input.insertRows ?? [])];
  const updateRows = [...(input.updateRows ?? [])];
  const insertValues: Array<{ table: unknown; values: unknown }> = [];
  const updateValues: Array<{ table: unknown; values: unknown }> = [];

  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => {
        const rows = selectRows.shift() ?? [];
        const builder = {
          for: vi.fn(() => builder),
          limit: vi.fn(async () => rows),
          orderBy: vi.fn(() => builder),
        };
        return builder;
      }),
    })),
  }));
  const insert = vi.fn((table: unknown) => ({
    values: vi.fn((values: unknown) => {
      insertValues.push({ table, values });
      const promise = Promise.resolve([]);
      return Object.assign(promise, {
        returning: vi.fn(async () => insertRows.shift() ?? []),
      });
    }),
  }));
  const update = vi.fn((table: unknown) => ({
    set: vi.fn((values: unknown) => {
      updateValues.push({ table, values });
      return {
        where: vi.fn(() => ({
          returning: vi.fn(async () => updateRows.shift() ?? []),
        })),
      };
    }),
  }));
  const tx = { select, insert, update };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  const db = { select, insert, transaction } as unknown as KarbanDatabase;
  return { db, transaction, select, insert, update, insertValues, updateValues };
}

function service(db: KarbanDatabase) { return new SupportService(db); }

const openTicket = {
  id: 'ticket-1', userId: 'customer-1', subject: 'بررسی حساب', body: 'شرح اولیه درخواست',
  status: 'open', priority: 'high', assignedToUserId: null,
};

describe('SupportService ticket conversations and assignment', () => {
  it('creates a ticket and its initial customer message atomically', async () => {
    const ticket = { id: 'ticket-1', subject: 'بررسی حساب', status: 'open', priority: 'normal', createdAt: new Date() };
    const harness = createHarness({ insertRows: [[ticket]] });

    const result = await service(harness.db).create('customer-1', {
      subject: ' بررسی حساب ', body: ' لطفاً حساب من را بررسی کنید. ',
    }, '192.0.2.20');

    expect(result).toEqual(ticket);
    expect(harness.insertValues[0]).toMatchObject({
      table: supportTickets,
      values: { userId: 'customer-1', subject: 'بررسی حساب', body: 'لطفاً حساب من را بررسی کنید.' },
    });
    expect(harness.insertValues[1]).toMatchObject({
      table: supportTicketMessages,
      values: { ticketId: 'ticket-1', authorUserId: 'customer-1', authorType: 'customer' },
    });
    expect(harness.insertValues[2]).toMatchObject({
      table: auditLogs,
      values: { action: 'support_ticket.created', entityId: 'ticket-1' },
    });
    expect(harness.transaction).toHaveBeenCalledOnce();
  });

  it('rejects whitespace-only ticket subjects or messages before opening a transaction', async () => {
    const harness = createHarness();
    const support = service(harness.db);

    await expect(support.create('customer-1', { subject: '   ', body: 'یک متن معتبر برای درخواست' }))
      .rejects.toBeInstanceOf(BadRequestException);
    await expect(support.create('customer-1', { subject: 'موضوع معتبر', body: '          ' }))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(harness.transaction).not.toHaveBeenCalled();
  });

  it('claims an unassigned ticket under a row lock and moves it to in progress', async () => {
    const harness = createHarness({
      selectRows: [[openTicket]],
      updateRows: [[{ id: 'ticket-1' }]],
    });

    await expect(service(harness.db).claimTicket('support-1', 'support', 'ticket-1'))
      .resolves.toEqual({ id: 'ticket-1', assignedToUserId: 'support-1', status: 'in_progress' });

    expect(harness.updateValues[0]).toMatchObject({
      table: supportTickets,
      values: { assignedToUserId: 'support-1', status: 'in_progress' },
    });
    expect(harness.insertValues[0]).toMatchObject({
      table: auditLogs,
      values: { action: 'support_ticket.claimed', entityId: 'ticket-1' },
    });
  });

  it('prevents support agents from taking another agent’s ticket', async () => {
    const harness = createHarness({
      selectRows: [[{ ...openTicket, status: 'in_progress', assignedToUserId: 'support-2' }]],
    });

    await expect(service(harness.db).claimTicket('support-1', 'support', 'ticket-1'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.update).not.toHaveBeenCalled();
  });

  it('allows an admin to reassign a ticket from another agent', async () => {
    const harness = createHarness({
      selectRows: [[{ ...openTicket, status: 'in_progress', assignedToUserId: 'support-2' }]],
      updateRows: [[{ id: 'ticket-1' }]],
    });

    await expect(service(harness.db).claimTicket('admin-1', 'admin', 'ticket-1'))
      .resolves.toEqual({ id: 'ticket-1', assignedToUserId: 'admin-1', status: 'in_progress' });
    expect(harness.updateValues[0]).toMatchObject({
      values: { assignedToUserId: 'admin-1', status: 'in_progress' },
    });
  });

  it('does not expose an active ticket assigned to another support agent', async () => {
    const harness = createHarness({ selectRows: [[{
      id: 'ticket-1', status: 'in_progress', assignedToUserId: 'support-2',
    }]] });

    await expect(service(harness.db).getMessagesForStaff('support-1', 'support', 'ticket-1'))
      .rejects.toBeInstanceOf(NotFoundException);
  });

  it('allows admins to read any ticket conversation', async () => {
    const message = { id: 'message-1', authorUserId: 'customer-1', authorType: 'customer', body: 'شرح', createdAt: new Date() };
    const harness = createHarness({ selectRows: [[{
      id: 'ticket-1', status: 'closed', assignedToUserId: 'support-2',
    }], [message]] });

    await expect(service(harness.db).getMessagesForStaff('admin-1', 'admin', 'ticket-1'))
      .resolves.toEqual([message]);
  });

  it('requires the assigned staff member before sending a staff reply', async () => {
    const harness = createHarness({ selectRows: [[{ ...openTicket, assignedToUserId: 'support-2' }]] });

    await expect(service(harness.db).replyAsStaff('support-1', 'support', 'ticket-1', { body: 'پاسخ پشتیبانی' }))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.insert).not.toHaveBeenCalled();
  });

  it('stores staff replies, notifies the requester, and audits without copying message text', async () => {
    const message = { id: 'message-1', ticketId: 'ticket-1' };
    const harness = createHarness({
      selectRows: [[{ ...openTicket, status: 'in_progress', assignedToUserId: 'support-1' }]],
      insertRows: [[message]],
    });

    await expect(service(harness.db).replyAsStaff('support-1', 'support', 'ticket-1', {
      body: 'پاسخ دقیق پشتیبانی',
    })).resolves.toEqual(message);

    expect(harness.insertValues[0]).toMatchObject({
      table: supportTicketMessages,
      values: { authorUserId: 'support-1', authorType: 'support', body: 'پاسخ دقیق پشتیبانی' },
    });
    expect(harness.insertValues[1]).toMatchObject({
      table: notifications,
      values: { userId: 'customer-1', type: 'support_ticket_reply' },
    });
    expect(harness.insertValues[2]).toMatchObject({
      table: auditLogs,
      values: { action: 'support_ticket.staff_reply', metadata: { messageId: 'message-1', authorType: 'support', bodyLength: 'پاسخ دقیق پشتیبانی'.length } },
    });
  });

  it('reopens a resolved ticket when its owner replies and notifies the assigned agent', async () => {
    const message = { id: 'message-2', ticketId: 'ticket-1' };
    const harness = createHarness({
      selectRows: [[{ ...openTicket, status: 'resolved', assignedToUserId: 'support-1' }]],
      insertRows: [[message]],
    });

    await expect(service(harness.db).replyAsCustomer('customer-1', 'ticket-1', {
      body: 'هنوز مشکل من حل نشده است.',
    })).resolves.toEqual(message);

    expect(harness.updateValues[0]).toMatchObject({
      table: supportTickets,
      values: { status: 'open' },
    });
    expect(harness.insertValues[1]).toMatchObject({
      table: notifications,
      values: { userId: 'support-1', type: 'support_ticket_customer_reply' },
    });
  });

  it('returns the ordered conversation only after confirming ticket ownership', async () => {
    const message = { id: 'message-1', authorUserId: 'customer-1', authorType: 'customer', body: 'شرح درخواست', createdAt: new Date() };
    const harness = createHarness({ selectRows: [[{ id: 'ticket-1' }], [message]] });

    await expect(service(harness.db).getMessagesForOwner('customer-1', 'ticket-1'))
      .resolves.toEqual([message]);

    expect(harness.select).toHaveBeenCalledTimes(2);
  });

  it('notifies the requester when an assigned agent resolves a ticket', async () => {
    const ticket = { ...openTicket, status: 'in_progress', assignedToUserId: 'support-1' };
    const harness = createHarness({ selectRows: [[ticket]], updateRows: [[{ id: 'ticket-1' }]] });

    await expect(service(harness.db).updateStatus('support-1', 'support', 'ticket-1', 'resolved'))
      .resolves.toEqual({ id: 'ticket-1', status: 'resolved' });

    expect(harness.updateValues[0]).toMatchObject({ table: supportTickets, values: { status: 'resolved' } });
    expect(harness.insertValues[0]).toMatchObject({
      table: notifications,
      values: { userId: 'customer-1', type: 'support_ticket_status' },
    });
    expect(harness.insertValues[1]).toMatchObject({
      table: auditLogs,
      values: { action: 'support_ticket.status_changed', entityId: 'ticket-1' },
    });
  });

  it('does not expose ticket messages to a different customer', async () => {
    const harness = createHarness({ selectRows: [[]] });

    await expect(service(harness.db).getMessagesForOwner('customer-2', 'ticket-1'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.select).toHaveBeenCalledOnce();
  });

  it('does not allow customers to reply to a closed ticket', async () => {
    const harness = createHarness({ selectRows: [[{ ...openTicket, status: 'closed' }]] });

    await expect(service(harness.db).replyAsCustomer('customer-1', 'ticket-1', {
      body: 'می‌خواهم دوباره پیگیری کنم.',
    })).rejects.toBeInstanceOf(ConflictException);

    expect(harness.insert).not.toHaveBeenCalled();
  });
});
