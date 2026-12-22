import { ForbiddenException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { MessagingService } from './messaging.service.js';

function databaseWithoutMembership() {
  const select = vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => []),
      })),
    })),
  }));
  const insert = vi.fn();
  const update = vi.fn();
  const transaction = vi.fn();
  return {
    db: { select, insert, update, transaction } as unknown as KarbanDatabase,
    select,
    insert,
    update,
    transaction,
  };
}

describe('MessagingService conversation membership authorization', () => {
  it('does not disclose messages to a user who is not a conversation member', async () => {
    const mocks = databaseWithoutMembership();
    const service = new MessagingService(mocks.db);

    await expect(service.listMessages('user-outsider', 'conversation-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.select).toHaveBeenCalledOnce();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('does not allow a non-member to send messages or create notifications', async () => {
    const mocks = databaseWithoutMembership();
    const service = new MessagingService(mocks.db);

    await expect(service.send('user-outsider', 'conversation-1', 'hello'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('does not allow a non-member to update read state', async () => {
    const mocks = databaseWithoutMembership();
    const service = new MessagingService(mocks.db);

    await expect(service.markRead('user-outsider', 'conversation-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(mocks.update).not.toHaveBeenCalled();
  });
});
