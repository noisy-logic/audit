/** Message rows as routes answer them: summaries for lists, threads and search. */
import type { ComponentQueries } from "@audit/component-sdk/server"
import { type Cursor, notFound } from "../http/respond.ts"
import { isUuid, type MailboxInput } from "../http/validate.ts"

export interface MessageRow {
  id: string
  account_id: string
  folder_id: string
  /** Where the page shows it: its folder, or where a pending move takes it. */
  view_folder_id: string
  uid: string | number | null
  message_id: string | null
  in_reply_to: string | null
  refs: ReadonlyArray<string>
  thread_id: string
  subject: string
  from_name: string
  from_address: string
  recipients: unknown
  sent_at: Date | string | null
  received_at: Date | string
  size: number
  seen: boolean
  flagged: boolean
  answered: boolean
  draft: boolean
  has_attachments: boolean
  /** Only on full rows (`ownedMessage`). */
  sender_verified?: boolean
  snippet: string
  body_fetched: boolean
  body_text: string | null
  body_html: string | null
}

/** Columns of a summary; bodies stay in the database until a message is opened. */
export const SUMMARY_COLUMNS = `m.id, m.account_id, m.folder_id, m.view_folder_id, m.uid, m.message_id, m.in_reply_to, m.refs, m.thread_id,
  m.subject, m.from_name, m.from_address, m.recipients, m.sent_at, m.received_at, m.size, m.seen, m.flagged,
  m.answered, m.draft, m.has_attachments, m.snippet, m.body_fetched, null as body_text, null as body_html`

export interface Recipients {
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  readonly bcc: ReadonlyArray<MailboxInput>
  readonly replyTo: ReadonlyArray<MailboxInput>
}

export const recipientsOf = (row: MessageRow): Recipients => {
  const value = (
    typeof row.recipients === "string" ? JSON.parse(row.recipients) : row.recipients
  ) as Partial<Recipients>
  return {
    to: value.to ?? [],
    cc: value.cc ?? [],
    bcc: value.bcc ?? [],
    replyTo: value.replyTo ?? [],
  }
}

export interface MessageSummary {
  readonly id: string
  readonly accountId: string
  readonly folderId: string
  readonly threadId: string
  readonly subject: string
  readonly from: MailboxInput
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  /** The Date header, or when the server received it. */
  readonly date: string
  readonly receivedAt: string
  readonly seen: boolean
  readonly flagged: boolean
  readonly answered: boolean
  readonly hasAttachments: boolean
  readonly snippet: string
  readonly size: number
}

export const summaryOf = (row: MessageRow): MessageSummary => {
  const recipients = recipientsOf(row)
  return {
    id: row.id,
    accountId: row.account_id,
    folderId: row.view_folder_id,
    threadId: row.thread_id,
    subject: row.subject,
    from: { name: row.from_name, address: row.from_address },
    to: recipients.to,
    cc: recipients.cc,
    date: new Date(row.sent_at ?? row.received_at).toISOString(),
    receivedAt: new Date(row.received_at).toISOString(),
    seen: row.seen,
    flagged: row.flagged,
    answered: row.answered,
    hasAttachments: row.has_attachments,
    snippet: row.snippet,
    size: Number(row.size),
  }
}

/** The person's message with its body columns, or 404. */
export const ownedMessage = async (
  db: ComponentQueries,
  userId: string,
  id: string | undefined,
): Promise<MessageRow> => {
  if (!isUuid(id)) throw notFound()
  const [row] = await db.query<MessageRow>(
    `select m.* from messages m join accounts a on a.id = m.account_id where m.id = $1 and a.user_id = $2 and not m.hidden`,
    [id, userId],
  )
  if (row === undefined) throw notFound()
  return row
}

export interface ThreadSummary {
  readonly threadId: string
  readonly accountId: string
  /** The folder of `latest`, as the page shows it. */
  readonly folderId: string
  readonly subject: string
  /** The newest message of the thread in this folder. */
  readonly latest: MessageSummary
  readonly messageCount: number
  readonly unreadCount: number
  readonly flagged: boolean
  readonly participants: ReadonlyArray<MailboxInput>
}

/**
 * Threads with a message in any of `folderIds`, newest first, each at its newest message there,
 * after `cursor` (that message's time and id, so pages are stable). Each folder is read newest
 * first through `messages_view_folder_time` and stops after `limit` threads, so the cost follows
 * the page size, not the folder's.
 */
export const folderThreads = async (
  db: ComponentQueries,
  folderIds: ReadonlyArray<string>,
  cursor: Cursor | null,
  limit: number,
): Promise<Array<ThreadSummary>> => {
  const rows = await db.query<
    MessageRow & {
      message_count: number
      unread_count: number
      any_flagged: boolean
      participants: unknown
    }
  >(
    `with latest as (
       select x.* from unnest($1::uuid[]) as f(id)
       cross join lateral (
         select ${SUMMARY_COLUMNS} from messages m
          where m.view_folder_id = f.id and not m.hidden
            and (m.received_at, m.id) < ($2::timestamptz, $3::uuid)
            and not exists (
              select 1 from messages n
               where n.account_id = m.account_id and n.thread_id = m.thread_id
                 and n.view_folder_id = any($1::uuid[]) and not n.hidden
                 and (n.received_at, n.id) > (m.received_at, m.id))
          order by m.received_at desc, m.id desc
          limit $4) x
       order by x.received_at desc, x.id desc
       limit $4
     )
     select l.*,
            (select count(*) from messages t where t.account_id = l.account_id and t.thread_id = l.thread_id and not t.hidden) as message_count,
            (select count(*) from messages t where t.account_id = l.account_id and t.thread_id = l.thread_id and not t.hidden and not t.seen) as unread_count,
            (select coalesce(bool_or(t.flagged), false) from messages t where t.account_id = l.account_id and t.thread_id = l.thread_id and not t.hidden) as any_flagged,
            (select coalesce(jsonb_agg(p), '[]') from (
               select distinct on (t.from_address) jsonb_build_object('name', t.from_name, 'address', t.from_address) as p
                 from messages t where t.account_id = l.account_id and t.thread_id = l.thread_id and not t.hidden limit 5) s) as participants
       from latest l
      order by l.received_at desc, l.id desc`,
    // No cursor: from the very top, so one plan serves every page.
    [
      folderIds,
      cursor?.at ?? "infinity",
      cursor?.id ?? "ffffffff-ffff-ffff-ffff-ffffffffffff",
      limit,
    ],
  )
  return rows.map((row) => ({
    threadId: row.thread_id,
    accountId: row.account_id,
    folderId: row.view_folder_id,
    subject: row.subject,
    latest: summaryOf(row),
    messageCount: Number(row.message_count),
    unreadCount: Number(row.unread_count),
    flagged: row.any_flagged,
    participants: (typeof row.participants === "string"
      ? JSON.parse(row.participants)
      : row.participants) as Array<MailboxInput>,
  }))
}
