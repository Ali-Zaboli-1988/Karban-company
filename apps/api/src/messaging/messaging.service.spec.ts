import { ForbiddenException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { MessagingService } from './messaging.service.js';

function databaseWithoutMembership() {
  const query: Record<string, ReturnType<typeof vi.fn>> = {};
  query.where = vi.fn(() => query);
  query.for = vi.fn(() => query);
  query.limit = vi.fn(async () => []);
  const txSelect = vi.fn(() => ({ from: vi.fn(() => query) }));
  const txInsert = vi.fn();
  const transaction = vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
    callback({ select: txSelect, insert: txInsert }));
  const updateReturning = vi.fn(async () => []);
  const updateWhere = vi.fn(() => ({ returning: updateReturning }));
  const updateSet = vi.fn(() => ({ where: updateWhere }));
  const update = vi.fn(() => ({ set: updateSet }));
  return {
    db: { transaction, update } as unknown as KarbanDatabase,
    txSelect,
    txInsert,
    transaction,
    update,
    updateWhere,
  };
}

describe('MessagingService conversation membership authorization', () => {
  it('locks and verifies membership in the same transaction before reading messages', async () => {
    const mocks = databaseWithoutMembership();
    const service = new MessagingService(mocks.db);

    await expect(service.listMessages('user-outsider', 'conversation-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.txSelect).toHaveBeenCalledOnce();
  });

  it('locks and verifies membership in the same transaction before sending messages', async () => {
    const mocks = databaseWithoutMembership();
    const service = new MessagingService(mocks.db);

    await expect(service.send('user-outsider', 'conversation-1', 'hello'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.txSelect).toHaveBeenCalledOnce();
    expect(mocks.txInsert).not.toHaveBeenCalled();
  });

  it('does not allow a non-member to update read state', async () => {
    const mocks = databaseWithoutMembership();
    const service = new MessagingService(mocks.db);

    await expect(service.markRead('user-outsider', 'conversation-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.update).toHaveBeenCalledOnce();
    expect(mocks.updateWhere).toHaveBeenCalledOnce();
  });
});
