/**
 * The outbox. Sending queues the draft for `undoMs` (undo moves it back to a draft), then a
 * `send` job delivers it. Jobs are at-least-once, so delivery is guarded:
 * - a run claims the draft (`queued` to `sending`) with a lease, so a duplicate run does nothing;
 * - SMTP acceptance is recorded the moment it happens, and a retry after it only finishes the
 *   remaining steps (filing in Sent, marking the original answered), never sends again;
 * - a run that finds an expired lease without recorded acceptance (the process died mid-send)
 *   looks for the Message-ID in Sent first and treats a match as sent.
 * The one case left is a crash between SMTP accepting and the record being written with a
 * provider that does not file sent mail: that message can go out twice.
 */
import type {
  ComponentDatabase,
  ComponentJobs,
  ComponentLogger,
  ComponentSecrets,
} from "@audit/component-sdk/server"
import type { ImapFlow } from "imapflow"
import { loadAuth } from "../accounts/auth.ts"
import { type Dialer, smtpTransport } from "../accounts/connect.ts"
import type { MailLimits, MailTimings } from "../options.ts"
import { type Account, accountById } from "../store/accounts.ts"
import { type Draft, type DraftRow, toDraft } from "../store/drafts.ts"
import { folderByRole } from "../store/folders.ts"
import type { Sessions } from "../sync/session.ts"
import { buildRaw, envelopeRecipients, type OutgoingMessage } from "./compose.ts"

export const SEND_JOB = "send"

export interface OutboxDeps {
  readonly db: ComponentDatabase
  readonly jobs: ComponentJobs
  readonly secrets: ComponentSecrets
  readonly dialer: Dialer
  readonly sessions: Sessions
  readonly limits: MailLimits
  readonly timings: MailTimings
  readonly log: ComponentLogger
  readonly draftChanged: (account: Account, draftId: string) => Promise<void>
  /** Marks the answered message, as a local action sent to the server later. */
  readonly markAnswered: (account: Account, messageId: string) => Promise<void>
}

/** Queues a draft; it leaves once the undo window has passed. Null when it is not a draft. */
export const queueDraft = async (deps: OutboxDeps, draftId: string): Promise<Draft | null> => {
  const [row] = await deps.db.query<DraftRow>(
    `update drafts set state = 'queued', send_at = now() + $2 * interval '1 millisecond', attempts = 0,
                       last_error = null, lease_until = null, updated_at = now()
      where id = $1 and state in ('draft', 'failed') returning *`,
    [draftId, deps.timings.undoMs],
  )
  if (row === undefined) return null
  const draft = toDraft(row)
  await deps.jobs.enqueue(
    SEND_JOB,
    { draftId },
    { startAfter: draft.sendAt ?? new Date(), singletonKey: `send:${draftId}` },
  )
  return draft
}

/** Moves a queued draft back while its undo window lasts. Null when it is too late. */
export const undoSend = async (db: ComponentDatabase, draftId: string): Promise<Draft | null> => {
  const [row] = await db.query<DraftRow>(
    `update drafts set state = 'draft', send_at = null, updated_at = now()
      where id = $1 and state = 'queued' and send_at > now() returning *`,
    [draftId],
  )
  return row === undefined ? null : toDraft(row)
}

class Busy extends Error {}

type Claim =
  | { readonly kind: "claimed"; readonly draft: Draft; readonly recovered: boolean }
  | { readonly kind: "later"; readonly at: Date }
  | { readonly kind: "busy" }
  | { readonly kind: "done" }

const claim = (deps: OutboxDeps, draftId: string): Promise<Claim> =>
  deps.db.transaction(async (tx) => {
    const [row] = await tx.query<DraftRow & { due: boolean; expired: boolean }>(
      `select *, (send_at <= now()) as due, (lease_until is null or lease_until < now()) as expired
         from drafts where id = $1 for update`,
      [draftId],
    )
    if (row === undefined) return { kind: "done" }
    const draft = toDraft(row)
    if (draft.state === "queued" && !row.due)
      return { kind: "later", at: draft.sendAt ?? new Date() }
    if (draft.state === "sending" && !row.expired) return { kind: "busy" }
    if (draft.state !== "queued" && draft.state !== "sending") return { kind: "done" }
    const [claimed] = await tx.query<DraftRow>(
      `update drafts set state = 'sending', lease_until = now() + $2 * interval '1 millisecond',
                         attempts = attempts + 1, updated_at = now()
        where id = $1 returning *`,
      [draftId, deps.timings.sendLeaseMs],
    )
    // A `sending` draft whose lease ran out was left by a run that died; it may have been sent.
    return { kind: "claimed", draft: toDraft(claimed!), recovered: draft.state === "sending" }
  })

const outgoing = async (
  deps: OutboxDeps,
  account: Account,
  draft: Draft,
): Promise<OutgoingMessage> => {
  const attachments = await deps.db.query<{
    filename: string
    mime_type: string
    content: Uint8Array
  }>(
    `select filename, mime_type, content from draft_attachments where draft_id = $1 order by filename, id`,
    [draft.id],
  )
  return {
    from: { name: account.displayName, address: account.email },
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text: draft.text,
    html: draft.html,
    messageId: draft.messageId,
    inReplyTo: draft.inReplyTo,
    refs: draft.refs,
    date: draft.sendAt ?? draft.updatedAt,
    attachments: attachments.map((row) => ({
      filename: row.filename,
      mimeType: row.mime_type,
      content: row.content,
    })),
  }
}

const inSent = async (client: ImapFlow, path: string, messageId: string): Promise<boolean> => {
  const lock = await client.getMailboxLock(path, { description: "outbox" })
  try {
    const found = await client.search({ header: { "message-id": `<${messageId}>` } }, { uid: true })
    return Array.isArray(found) && found.length > 0
  } finally {
    lock.release()
  }
}

/** Whether SMTP refused the message for good (5xx), so retrying cannot help. */
const permanent = (error: unknown): boolean => {
  const code =
    typeof error === "object" && error !== null && "responseCode" in error
      ? Number(error.responseCode)
      : 0
  return code >= 500 && code < 600
}

const finish = async (deps: OutboxDeps, account: Account, draft: Draft): Promise<void> => {
  await deps.db.transaction(async (tx) => {
    await tx.query(
      `update drafts set state = 'sent', lease_until = null, last_error = null, updated_at = now() where id = $1`,
      [draft.id],
    )
    await tx.query(`delete from draft_attachments where draft_id = $1`, [draft.id])
  })
  if (draft.sourceMessageId !== null && draft.mode !== "forward") {
    await deps.markAnswered(account, draft.sourceMessageId).catch((error: unknown) => {
      deps.log.warn("Could not mark the answered message", {
        accountId: account.id,
        error: String(error),
      })
    })
  }
  await deps.draftChanged(account, draft.id)
}

/** The `send` job. */
export const runSendJob = async (deps: OutboxDeps, data: unknown): Promise<void> => {
  const draftId =
    typeof data === "object" && data !== null && "draftId" in data ? String(data.draftId) : ""
  const claimed = await claim(deps, draftId)
  if (claimed.kind === "done") return
  if (claimed.kind === "busy") throw new Busy("Another run is sending this message")
  if (claimed.kind === "later") {
    await deps.jobs.enqueue(
      SEND_JOB,
      { draftId },
      { startAfter: claimed.at, singletonKey: `send:${draftId}` },
    )
    return
  }
  let draft = claimed.draft
  const account = await accountById(deps.db, draft.accountId)
  if (account === null) return
  const session = deps.sessions.of(account)
  try {
    const message = await outgoing(deps, account, draft)
    const sent = await folderByRole(deps.db, account.id, "sent")
    if (draft.smtpAcceptedAt === null && claimed.recovered && sent !== null) {
      if (await session.run((client) => inSent(client, sent.path, draft.messageId))) {
        await deps.db.query(
          `update drafts set smtp_accepted_at = now(), sent_copy_done = true where id = $1`,
          [draft.id],
        )
        draft = { ...draft, smtpAcceptedAt: new Date(), sentCopyDone: true }
      }
    }
    if (draft.smtpAcceptedAt === null) {
      const transport = await smtpTransport(
        deps.dialer,
        account.smtp,
        await loadAuth(deps.secrets, account),
      )
      try {
        await transport.sendMail({
          envelope: { from: account.email, to: envelopeRecipients(message) },
          raw: await buildRaw(message, false),
        })
      } finally {
        transport.close()
      }
      await deps.db.query(`update drafts set smtp_accepted_at = now() where id = $1`, [draft.id])
      draft = { ...draft, smtpAcceptedAt: new Date() }
    }
    if (!draft.sentCopyDone && account.sentCopy === "append" && sent !== null) {
      const raw = await buildRaw(message, true)
      await session.run((client) => client.append(sent.path, raw, ["\\Seen"], message.date))
      await deps.db.query(`update drafts set sent_copy_done = true where id = $1`, [draft.id])
      session.requestSyncAll()
    }
    await finish(deps, account, draft)
  } catch (error) {
    const accepted = draft.smtpAcceptedAt !== null
    const giveUp = !accepted && (permanent(error) || draft.attempts >= deps.limits.sendAttempts)
    const reason = error instanceof Error ? error.message.slice(0, 300) : "Sending failed"
    if (accepted && draft.attempts >= deps.limits.sendAttempts) {
      // Delivered; only filing the copy keeps failing. Sent is still the outcome.
      deps.log.warn("Sent mail could not be filed in Sent", {
        accountId: account.id,
        error: reason,
      })
      await finish(deps, account, draft)
      return
    }
    await deps.db.query(
      `update drafts set state = $2, lease_until = null, last_error = $3, updated_at = now() where id = $1`,
      [draft.id, giveUp ? "failed" : accepted ? "sending" : "queued", reason],
    )
    await deps.draftChanged(account, draft.id)
    if (giveUp) return
    throw error
  }
}
