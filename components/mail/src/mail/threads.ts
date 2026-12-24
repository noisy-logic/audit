/**
 * Conversations: a message joins the thread of any message it references (References,
 * In-Reply-To) or that references it; when it references nothing known, a reply-prefixed subject
 * joins the latest thread with the same base subject from the last 60 days. A message linking two
 * threads merges them.
 */
import type { ComponentQueries } from "@audit/component-sdk/server"

export interface ThreadKeys {
  readonly accountId: string
  readonly messageId: string | null
  /** In-Reply-To first, then References. */
  readonly references: ReadonlyArray<string>
  readonly baseSubject: string
  readonly isReply: boolean
  readonly date: Date
}

export const assignThread = async (tx: ComponentQueries, keys: ThreadKeys): Promise<string> => {
  const linked = await tx.query<{ thread_id: string }>(
    `select distinct thread_id from messages
      where account_id = $1
        and ((message_id = any($2::text[])) or ($3::text is not null and $3 = any(refs)))`,
    [keys.accountId, keys.references, keys.messageId],
  )
  const [first, ...others] = linked.map((row) => row.thread_id)
  if (first !== undefined) {
    if (others.length > 0) {
      await tx.query(
        `update messages set thread_id = $1 where account_id = $2 and thread_id = any($3::uuid[])`,
        [first, keys.accountId, others],
      )
    }
    return first
  }
  if (keys.isReply && keys.baseSubject !== "") {
    const [bySubject] = await tx.query<{ thread_id: string }>(
      `select thread_id from messages
        where account_id = $1 and base_subject = $2
          and received_at between $3::timestamptz - interval '60 days' and $3::timestamptz + interval '1 day'
        order by received_at desc limit 1`,
      [keys.accountId, keys.baseSubject, keys.date],
    )
    if (bySubject !== undefined) return bySubject.thread_id
  }
  return crypto.randomUUID()
}
