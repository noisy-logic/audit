/** Draft rows: messages being written, waiting out the undo window, sending or sent. */
import type { ComponentQueries } from "@audit/component-sdk/server"
import type { ComposeMode } from "../compose/compose.ts"
import { notFound } from "../http/respond.ts"
import { isUuid, type MailboxInput } from "../http/validate.ts"

/** `unknown`: the connection failed after the message was handed over; it is not sent again by itself. */
export type DraftState = "draft" | "queued" | "sending" | "sent" | "failed" | "unknown"

export interface Draft {
  readonly id: string
  readonly accountId: string
  readonly state: DraftState
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  readonly bcc: ReadonlyArray<MailboxInput>
  readonly subject: string
  readonly text: string
  readonly html: string | null
  readonly mode: ComposeMode | null
  readonly sourceMessageId: string | null
  readonly inReplyTo: string | null
  readonly refs: ReadonlyArray<string>
  readonly messageId: string
  readonly sendAt: Date | null
  readonly leaseUntil: Date | null
  readonly attempts: number
  readonly smtpAcceptedAt: Date | null
  readonly smtpStartedAt: Date | null
  readonly sentCopyDone: boolean
  readonly rejected: ReadonlyArray<string>
  readonly lastError: string | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface DraftRow {
  id: string
  account_id: string
  state: DraftState
  to_addresses: unknown
  cc_addresses: unknown
  bcc_addresses: unknown
  subject: string
  body_text: string
  body_html: string | null
  compose_mode: ComposeMode | null
  source_message_id: string | null
  in_reply_to: string | null
  refs: ReadonlyArray<string>
  message_id: string
  send_at: Date | string | null
  lease_until: Date | string | null
  attempts: number
  smtp_accepted_at: Date | string | null
  smtp_started_at: Date | string | null
  sent_copy_done: boolean
  rejected: ReadonlyArray<string>
  last_error: string | null
  created_at: Date | string
  updated_at: Date | string
}

const date = (value: Date | string | null): Date | null => (value === null ? null : new Date(value))

const list = (value: unknown): ReadonlyArray<MailboxInput> =>
  (typeof value === "string" ? JSON.parse(value) : value) as ReadonlyArray<MailboxInput>

export const toDraft = (row: DraftRow): Draft => ({
  id: row.id,
  accountId: row.account_id,
  state: row.state,
  to: list(row.to_addresses),
  cc: list(row.cc_addresses),
  bcc: list(row.bcc_addresses),
  subject: row.subject,
  text: row.body_text,
  html: row.body_html,
  mode: row.compose_mode,
  sourceMessageId: row.source_message_id,
  inReplyTo: row.in_reply_to,
  refs: row.refs,
  messageId: row.message_id,
  sendAt: date(row.send_at),
  leaseUntil: date(row.lease_until),
  attempts: Number(row.attempts),
  smtpAcceptedAt: date(row.smtp_accepted_at),
  smtpStartedAt: date(row.smtp_started_at),
  sentCopyDone: row.sent_copy_done,
  rejected: row.rejected,
  lastError: row.last_error,
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
})

export const draftById = async (db: ComponentQueries, id: string): Promise<Draft | null> => {
  const [row] = await db.query<DraftRow>(`select * from drafts where id = $1`, [id])
  return row === undefined ? null : toDraft(row)
}

/** The person's draft, or 404. */
export const ownedDraft = async (
  db: ComponentQueries,
  userId: string,
  id: string | undefined,
): Promise<Draft> => {
  if (!isUuid(id)) throw notFound()
  const [row] = await db.query<DraftRow>(
    `select d.* from drafts d join accounts a on a.id = d.account_id where d.id = $1 and a.user_id = $2`,
    [id, userId],
  )
  if (row === undefined) throw notFound()
  return toDraft(row)
}

export interface DraftAttachmentView {
  readonly id: string
  readonly filename: string
  readonly mimeType: string
  readonly size: number
}

export interface DraftView {
  readonly id: string
  readonly accountId: string
  readonly state: DraftState
  readonly to: ReadonlyArray<MailboxInput>
  readonly cc: ReadonlyArray<MailboxInput>
  readonly bcc: ReadonlyArray<MailboxInput>
  readonly subject: string
  readonly text: string
  readonly html: string | null
  readonly mode: ComposeMode | null
  readonly sourceMessageId: string | null
  readonly attachments: ReadonlyArray<DraftAttachmentView>
  /** When the message leaves the outbox; it can be undone until then. */
  readonly sendAt: string | null
  readonly sentAt: string | null
  /** Recipients the SMTP server refused while it accepted the others. */
  readonly rejected: ReadonlyArray<string>
  readonly lastError: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

export const draftView = async (db: ComponentQueries, draft: Draft): Promise<DraftView> => {
  const attachments = await db.query<{
    id: string
    filename: string
    mime_type: string
    size: number
  }>(
    `select id, filename, mime_type, size from draft_attachments where draft_id = $1 order by filename, id`,
    [draft.id],
  )
  return {
    id: draft.id,
    accountId: draft.accountId,
    state: draft.state,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text: draft.text,
    html: draft.html,
    mode: draft.mode,
    sourceMessageId: draft.sourceMessageId,
    attachments: attachments.map((row) => ({
      id: row.id,
      filename: row.filename,
      mimeType: row.mime_type,
      size: Number(row.size),
    })),
    sendAt: draft.sendAt?.toISOString() ?? null,
    sentAt: draft.smtpAcceptedAt?.toISOString() ?? null,
    rejected: draft.rejected,
    lastError: draft.lastError,
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
  }
}
