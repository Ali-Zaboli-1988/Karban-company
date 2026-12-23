import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { applications, candidateProfiles, companies, conversationMembers, conversations, jobs, messages, notifications } from '../database/schema.js';

@Injectable()
export class MessagingService {
  constructor(@Inject(DATABASE) private readonly db: KarbanDatabase) {}

  async listConversations(userId: string) {
    return this.db.select({
      id: conversations.id,
      applicationId: conversations.applicationId,
      createdAt: conversations.createdAt,
      lastReadAt: conversationMembers.lastReadAt,
      jobTitle: jobs.title,
      companyName: companies.name,
      candidateName: candidateProfiles.fullName,
      counterpartUserId: sql<string>`(SELECT member.user_id FROM conversation_members AS member WHERE member.conversation_id = ${conversations.id} AND member.user_id <> ${userId} LIMIT 1)`,
    }).from(conversationMembers)
      .innerJoin(conversations, eq(conversationMembers.conversationId, conversations.id))
      .leftJoin(applications, eq(conversations.applicationId, applications.id))
      .leftJoin(jobs, eq(applications.jobId, jobs.id))
      .leftJoin(companies, eq(jobs.companyId, companies.id))
      .leftJoin(candidateProfiles, eq(applications.candidateId, candidateProfiles.userId))
      .where(eq(conversationMembers.userId, userId))
      .orderBy(desc(conversations.createdAt));
  }

  async listMessages(userId: string, conversationId: string) {
    return this.db.transaction(async (tx) => {
      const [membership] = await tx.select({ conversationId: conversationMembers.conversationId })
        .from(conversationMembers)
        .where(and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId),
        )).for('share').limit(1);
      if (!membership) throw new ForbiddenException('به این گفت‌وگو دسترسی ندارید.');

      const rows = await tx.select({
        id: messages.id,
        senderId: messages.senderId,
        body: sql<string>`CASE WHEN ${messages.moderationHiddenAt} IS NOT NULL THEN 'این پیام توسط ناظر مخفی شده است.' ELSE ${messages.body} END`,
        createdAt: messages.createdAt,
        readAt: messages.readAt,
        moderationHiddenAt: messages.moderationHiddenAt,
      }).from(messages)
        .where(eq(messages.conversationId, conversationId))
        .orderBy(desc(messages.createdAt))
        .limit(100);
      return rows.reverse();
    });
  }

  async send(userId: string, conversationId: string, body: string) {
    const cleanBody = body.trim();
    if (!cleanBody) throw new BadRequestException('متن پیام خالی است.');

    return this.db.transaction(async (tx) => {
      const [membership] = await tx.select({ conversationId: conversationMembers.conversationId })
        .from(conversationMembers)
        .where(and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, userId),
        )).for('share').limit(1);
      if (!membership) throw new ForbiddenException('به این گفت‌وگو دسترسی ندارید.');

      const [message] = await tx.insert(messages).values({
        conversationId,
        senderId: userId,
        body: cleanBody,
      }).returning({
        id: messages.id,
        senderId: messages.senderId,
        body: messages.body,
        createdAt: messages.createdAt,
      });

      const recipients = await tx.select({ userId: conversationMembers.userId })
        .from(conversationMembers)
        .where(eq(conversationMembers.conversationId, conversationId));
      const notificationsToInsert = recipients
        .filter((member) => member.userId !== userId)
        .map((member) => ({
          userId: member.userId,
          type: 'new_message',
          title: 'پیام جدید دریافت کردید',
          body: cleanBody.slice(0, 160),
          data: { conversationId, messageId: message.id },
        }));
      if (notificationsToInsert.length) await tx.insert(notifications).values(notificationsToInsert);
      return message;
    });
  }

  async markRead(userId: string, conversationId: string) {
    const [updated] = await this.db.update(conversationMembers).set({ lastReadAt: new Date() })
      .where(and(
        eq(conversationMembers.conversationId, conversationId),
        eq(conversationMembers.userId, userId),
      )).returning({ conversationId: conversationMembers.conversationId });
    if (!updated) throw new ForbiddenException('به این گفت‌وگو دسترسی ندارید.');
    return { read: true };
  }
}
