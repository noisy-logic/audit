/**
 * Assistant conversations, their messages and each person's auto-approve preferences.
 */
import { AiConversationStore, type ConversationRecord } from "@audit/application/ai/ports"
import { aiConversations, aiMessages, aiProposals, aiUserPreferences } from "@audit/db/schema"
import type { AiConversationId } from "@audit/domain/ai/ids"
import { and, asc, desc, eq, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../../database.ts"

const conversationColumns = {
  id: aiConversations.id,
  title: aiConversations.title,
  contextEntityId: aiConversations.contextEntityId,
  updatedAt: aiConversations.updatedAt,
}

const toRecord = (row: {
  readonly id: string
  readonly title: string
  readonly contextEntityId: string | null
  readonly updatedAt: Date
}): ConversationRecord => ({ ...row, id: row.id as AiConversationId })

export const AiConversationStoreLive = Layer.effect(
  AiConversationStore,
  Effect.gen(function* () {
    const db = yield* Db
    return AiConversationStore.of({
      findOwnConversation: (userId, conversationId) =>
        db
          .select(conversationColumns)
          .from(aiConversations)
          .where(and(eq(aiConversations.id, conversationId), eq(aiConversations.userId, userId)))
          .limit(1)
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toRecord(row))),
            Effect.orDie,
          ),
      listConversations: (userId, limit) =>
        db
          .select(conversationColumns)
          .from(aiConversations)
          .where(eq(aiConversations.userId, userId))
          .orderBy(desc(aiConversations.updatedAt))
          .limit(limit)
          .pipe(
            Effect.map((rows) => rows.map(toRecord)),
            Effect.orDie,
          ),
      insertConversation: (conversation) =>
        db
          .insert(aiConversations)
          .values({
            id: conversation.id,
            userId: conversation.userId,
            title: conversation.title,
            contextEntityId: conversation.contextEntityId,
            createdAt: conversation.createdAt,
            updatedAt: conversation.updatedAt,
          })
          .pipe(Effect.asVoid, Effect.orDie),
      deleteConversation: (conversationId) =>
        db
          .delete(aiConversations)
          .where(eq(aiConversations.id, conversationId))
          .pipe(Effect.asVoid, Effect.orDie),
      deleteConversationsIdleFor: (days) =>
        db
          .execute<{ id: string }>(sql`
            delete from ai_conversations
            where updated_at < now() - make_interval(days => ${days})
            returning id`)
          .pipe(
            Effect.map((result) => result.rows.length),
            Effect.orDie,
          ),
      listMessages: (conversationId) =>
        db
          .select({
            id: aiMessages.id,
            role: aiMessages.role,
            parts: aiMessages.parts,
            createdAt: aiMessages.createdAt,
          })
          .from(aiMessages)
          .where(eq(aiMessages.conversationId, conversationId))
          .orderBy(aiMessages.createdAt)
          .pipe(Effect.orDie),
      insertMessage: (message) =>
        Effect.gen(function* () {
          yield* db.insert(aiMessages).values({
            id: message.id,
            conversationId: message.conversationId,
            role: message.role,
            parts: [...message.parts],
          })
          yield* db
            .update(aiConversations)
            .set({ updatedAt: new Date() })
            .where(eq(aiConversations.id, message.conversationId))
        }).pipe(Effect.orDie),
      findPreferences: (userId) =>
        db
          .select({
            autoApproveTools: aiUserPreferences.autoApproveTools,
            generativeUi: aiUserPreferences.generativeUi,
          })
          .from(aiUserPreferences)
          .where(eq(aiUserPreferences.userId, userId))
          .limit(1)
          .pipe(
            Effect.map(([row]) => row),
            Effect.orDie,
          ),
      savePreferences: (userId, preferences) => {
        const values = {
          autoApproveTools: [...preferences.autoApproveTools],
          generativeUi: preferences.generativeUi,
        }
        return db
          .insert(aiUserPreferences)
          .values({ userId, ...values })
          .onConflictDoUpdate({
            target: aiUserPreferences.userId,
            set: { ...values, updatedAt: new Date() },
          })
          .pipe(Effect.asVoid, Effect.orDie)
      },
      erasePerson: (userId) =>
        Effect.gen(function* () {
          // Messages cascade with their conversation.
          yield* db.delete(aiProposals).where(eq(aiProposals.userId, userId))
          yield* db.delete(aiConversations).where(eq(aiConversations.userId, userId))
          yield* db.delete(aiUserPreferences).where(eq(aiUserPreferences.userId, userId))
        }).pipe(Effect.orDie),
      exportConversations: (userId) =>
        Effect.gen(function* () {
          const conversations = yield* db
            .select({
              id: aiConversations.id,
              title: aiConversations.title,
              createdAt: aiConversations.createdAt,
              updatedAt: aiConversations.updatedAt,
            })
            .from(aiConversations)
            .where(eq(aiConversations.userId, userId))
            .orderBy(asc(aiConversations.createdAt))
          const rows = yield* db
            .select({
              conversationId: aiMessages.conversationId,
              id: aiMessages.id,
              role: aiMessages.role,
              parts: aiMessages.parts,
              createdAt: aiMessages.createdAt,
            })
            .from(aiMessages)
            .innerJoin(aiConversations, eq(aiConversations.id, aiMessages.conversationId))
            .where(eq(aiConversations.userId, userId))
            .orderBy(asc(aiMessages.createdAt))
          const byConversation = Map.groupBy(rows, (row) => row.conversationId)
          return conversations.map((conversation) => ({
            ...conversation,
            messages: (byConversation.get(conversation.id) ?? []).map((row) => ({
              id: row.id,
              role: row.role,
              parts: row.parts,
              createdAt: row.createdAt,
            })),
          }))
        }).pipe(Effect.orDie),
    })
  }),
)
