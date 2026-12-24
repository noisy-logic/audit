/**
 * Full-text search over stored mail with Postgres (`simple` configuration, so every language is
 * matched word by word): subject, sender and body text, each word as a prefix. Only the person's
 * own accounts are searched.
 */
import type { ComponentQueries } from "@audit/component-sdk/server"
import type { Cursor } from "./http/respond.ts"
import { type MessageRow, SUMMARY_COLUMNS } from "./store/messages.ts"

/** `word:* & word:*` from free text; null when it has no words. Words are letters and digits only. */
export const prefixQuery = (text: string): string | null => {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 10)
  return words.length === 0 ? null : words.map((word) => `${word.slice(0, 60)}:*`).join(" & ")
}

export const searchMessages = async (
  db: ComponentQueries,
  input: {
    readonly userId: string
    readonly text: string
    readonly accountId: string | null
    readonly cursor: Cursor | null
    readonly limit: number
  },
): Promise<Array<MessageRow>> => {
  const query = prefixQuery(input.text)
  if (query === null) return []
  return db.query<MessageRow>(
    `select ${SUMMARY_COLUMNS} from messages m join accounts a on a.id = m.account_id
      where a.user_id = $1 and ($2::uuid is null or m.account_id = $2) and not m.hidden
        and m.search @@ to_tsquery('simple', $3)
        and ($4::timestamptz is null or (m.received_at, m.id) < ($4::timestamptz, $5::uuid))
      order by m.received_at desc, m.id desc limit $6`,
    [
      input.userId,
      input.accountId,
      query,
      input.cursor?.at ?? null,
      input.cursor?.id ?? null,
      input.limit,
    ],
  ) as Promise<Array<MessageRow>>
}
