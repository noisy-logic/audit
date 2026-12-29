/**
 * A person's conversations with the assistant, private to them, and how stored answers read back:
 * every tool result keeps the items it was drawn from, and wherever history is read again (the
 * conversation view, the prompt replayed to the model, the person's export) a result about an item
 * the person may no longer read is masked.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { hasGeneratedBlocks } from "@audit/genui/segments"
import { textVersion } from "@audit/genui/text"
import { isUuid } from "./config.ts"
import { invalid, notFound } from "./http.ts"

export type Part =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool-call"
      readonly callId: string
      readonly name: string
      readonly input: unknown
    }
  | {
      readonly type: "tool-result"
      readonly callId: string
      readonly name: string
      readonly output: unknown
      /** The items the output was drawn from; absent on results the built-in assistant stored. */
      readonly itemIds?: ReadonlyArray<string>
    }
  | { readonly type: "proposal"; readonly proposalId: string }

export interface Message {
  readonly id: string
  readonly role: "user" | "assistant" | "tool"
  readonly parts: ReadonlyArray<Part>
  readonly createdAt: Date
}

export interface Conversation {
  readonly id: string
  readonly title: string
  readonly contextEntityId: string | null
  readonly updatedAt: Date
}

/** A conversation as its person exports it: masked as they may read it now. */
export interface ExportedConversation extends Conversation {
  readonly messages: ReadonlyArray<Message>
}

/** A person's conversations, their messages, and how stored answers read back. */
export interface Conversations {
  /** The person's own conversation; someone else's, or a missing one, is refused as not found. */
  readonly own: (userId: string, conversationId: string) => Promise<Conversation>
  /** Their latest 50, most recently used first. */
  readonly list: (userId: string) => Promise<ReadonlyArray<Conversation>>
  /** A new one; a context item the person may not read is refused as not found. */
  readonly create: (
    userId: string,
    input: { readonly title?: string; readonly contextEntityId?: string },
  ) => Promise<Conversation>
  readonly remove: (userId: string, conversationId: string) => Promise<void>
  /** Every stored message, in order, as stored: pass them through `visible` before showing. */
  readonly messages: (conversationId: string) => Promise<ReadonlyArray<Message>>
  /**
   * Stores messages in order, in one transaction: a call is never kept without its result.
   * Returns their ids, in the same order.
   */
  readonly append: (
    conversationId: string,
    entries: ReadonlyArray<{ readonly role: Message["role"]; readonly parts: ReadonlyArray<Part> }>,
  ) => Promise<ReadonlyArray<string>>
  /**
   * Deletes what was stored after question `messageId` so it can be answered again in its place.
   * Only the conversation's last question can be.
   */
  readonly reopen: (conversationId: string, messageId: string) => Promise<void>
  /**
   * Stored messages as `userId` may see them now: each tool result about an item they may no
   * longer read is masked. With `plain`, answers lose their generated blocks for their text.
   */
  readonly visible: (
    userId: string,
    rows: ReadonlyArray<Message>,
    plain: boolean,
  ) => Promise<ReadonlyArray<Message>>
  /** Everything a person said to the assistant and it answered, masked as they may read it now. */
  readonly exportFor: (userId: string) => Promise<ReadonlyArray<ExportedConversation>>
  /** Deletes conversations idle longer than `days`, with their messages and proposals. */
  readonly purgeIdle: (days: number) => Promise<number>
}

/** What a masked result holds instead of its output. */
export const REDACTED_OUTPUT = {
  redacted: "This result is hidden because you no longer have access to an item it was about.",
} as const

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

/**
 * The items a stored result is about. One this component stored names them; one the built-in
 * assistant stored does not, so every id in its call's input and its output counts: masking too
 * much is safe, too little is not.
 */
const subjectsOf = (part: Extract<Part, { type: "tool-result" }>, input: unknown) =>
  part.itemIds ?? [
    ...new Set(JSON.stringify([input ?? null, part.output ?? null]).match(UUID_IN_TEXT) ?? []),
  ]

/** `text` with every generated block replaced by its text version. */
export const plainAnswer = (text: string): string =>
  hasGeneratedBlocks(text) ? textVersion(text) : text

export const createConversations = (host: ServerHost): Conversations => {
  const own = async (userId: string, conversationId: string): Promise<Conversation> => {
    if (!isUuid(conversationId)) throw notFound()
    // Someone else's conversation reads as missing.
    const [row] = await host.db.query<{
      id: string
      title: string
      context_entity_id: string | null
      updated_at: Date
    }>(
      `select id, title, context_entity_id, updated_at from ai_conversations
       where id = $1 and user_id = $2`,
      [conversationId, userId],
    )
    if (row === undefined) throw notFound()
    return {
      id: row.id,
      title: row.title,
      contextEntityId: row.context_entity_id,
      updatedAt: row.updated_at,
    }
  }

  const list = async (userId: string): Promise<ReadonlyArray<Conversation>> =>
    (
      await host.db.query<{
        id: string
        title: string
        context_entity_id: string | null
        updated_at: Date
      }>(
        `select id, title, context_entity_id, updated_at from ai_conversations
         where user_id = $1 order by updated_at desc limit 50`,
        [userId],
      )
    ).map((row) => ({
      id: row.id,
      title: row.title,
      contextEntityId: row.context_entity_id,
      updatedAt: row.updated_at,
    }))

  const create = async (
    userId: string,
    input: { readonly title?: string; readonly contextEntityId?: string },
  ): Promise<Conversation> => {
    // Context the person may not read is refused like a missing one.
    if (input.contextEntityId !== undefined) {
      if (!isUuid(input.contextEntityId)) throw notFound()
      if ((await host.items.get(userId, input.contextEntityId)) === null) throw notFound()
    }
    const id = crypto.randomUUID()
    await host.db.query(
      "insert into ai_conversations (id, user_id, title, context_entity_id) values ($1, $2, $3, $4)",
      [id, userId, input.title ?? "", input.contextEntityId ?? null],
    )
    return own(userId, id)
  }

  const remove = async (userId: string, conversationId: string) => {
    await own(userId, conversationId)
    await host.db.query("delete from ai_conversations where id = $1", [conversationId])
  }

  const messages = async (conversationId: string): Promise<ReadonlyArray<Message>> =>
    (
      await host.db.query<{
        id: string
        role: Message["role"]
        parts: ReadonlyArray<Part>
        created_at: Date
      }>(
        `select id, role, parts, created_at from ai_messages where conversation_id = $1
         order by created_at, id`,
        [conversationId],
      )
    ).map((row) => ({ id: row.id, role: row.role, parts: row.parts, createdAt: row.created_at }))

  const append: Conversations["append"] = async (conversationId, entries) => {
    const ids = entries.map(() => crypto.randomUUID())
    await host.db.transaction(async (tx) => {
      // Strictly rising times, so messages stored in one go keep their order.
      const at = Date.now()
      for (const [index, entry] of entries.entries()) {
        await tx.query(
          "insert into ai_messages (id, conversation_id, role, parts, created_at) values ($1, $2, $3, $4::text::jsonb, $5)",
          [
            ids[index],
            conversationId,
            entry.role,
            JSON.stringify(entry.parts),
            new Date(at + index),
          ],
        )
      }
      await tx.query("update ai_conversations set updated_at = now() where id = $1", [
        conversationId,
      ])
    })
    return ids
  }

  const reopen: Conversations["reopen"] = async (conversationId, messageId) =>
    host.db.transaction(async (tx) => {
      const [last] = await tx.query<{ id: string; created_at: Date }>(
        `select id, created_at from ai_messages where conversation_id = $1 and role = 'user'
         order by created_at desc, id desc limit 1 for update`,
        [conversationId],
      )
      if (last?.id !== messageId) throw invalid("Only the last question can be asked again")
      await tx.query(
        "delete from ai_messages where conversation_id = $1 and (created_at, id) > ($2::timestamptz, $3::uuid)",
        [conversationId, last.created_at, last.id],
      )
    })

  const visible: Conversations["visible"] = async (userId, rows, plain) => {
    const inputs = new Map<string, unknown>()
    const asked = new Set<string>()
    for (const row of rows) {
      for (const part of row.parts) {
        if (part.type === "tool-call") inputs.set(part.callId, part.input)
      }
    }
    for (const row of rows) {
      for (const part of row.parts) {
        if (part.type === "tool-result") {
          for (const id of subjectsOf(part, inputs.get(part.callId))) asked.add(id)
        }
      }
    }
    const readable = new Set(asked.size === 0 ? [] : await host.items.readable(userId, [...asked]))
    return rows.map((row) => ({
      ...row,
      parts: row.parts.map((part): Part => {
        if (part.type === "text" && plain && row.role === "assistant") {
          return { ...part, text: plainAnswer(part.text) }
        }
        if (part.type !== "tool-result") return part
        const hidden = subjectsOf(part, inputs.get(part.callId)).some((id) => !readable.has(id))
        return hidden ? { ...part, output: REDACTED_OUTPUT } : part
      }),
    }))
  }

  const exportFor = async (userId: string) => {
    const conversations = await list(userId)
    return Promise.all(
      conversations.map(async (conversation) => ({
        ...conversation,
        messages: await visible(userId, await messages(conversation.id), true),
      })),
    )
  }

  const purgeIdle = async (days: number) => {
    const removed = await host.db.query<{ id: string }>(
      `delete from ai_conversations where updated_at < now() - make_interval(days => $1)
       returning id`,
      [days],
    )
    return removed.length
  }

  return { own, list, create, remove, messages, append, reopen, visible, exportFor, purgeIdle }
}
