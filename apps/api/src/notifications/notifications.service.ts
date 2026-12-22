import { Injectable, NotFoundException } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, count, desc, eq, isNull } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { notifications } from '../database/schema.js';

@Injectable()
export class NotificationsService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async list(userId: string) {
    const [unread] = await this.db.select({ total: count() }).from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    const data = await this.db.select({
      id: notifications.id,
      type: notifications.type,
      title: notifications.title,
      body: notifications.body,
      data: notifications.data,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    }).from(notifications).where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.createdAt)).limit(50);
    return { unread: unread.total, data };
  }

  async markRead(userId: string, id: string) {
    const [updated] = await this.db.update(notifications).set({ readAt: new Date() })
      .where(and(eq(notifications.id, id), eq(notifications.userId, userId)))
      .returning({ id: notifications.id });
    if (!updated) throw new NotFoundException('اعلان پیدا نشد.');
    return { read: true };
  }
}
