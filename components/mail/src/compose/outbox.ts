/**
 * The outbox. Sending queues the draft for `undoMs` (undo moves it back to a draft), then a
 * `send` job delivers it. Jobs are at-least-once and run one at a time per component, so:
 * - a run claims the draft (`queued` to `sending`) with a lease; a duplicate run does nothing;
 * - a temporary failure schedules the next attempt itself, with backoff, and the job ends
 *   normally; after `sendAttempts` the draft fails and the person is told;
 * - SMTP acceptance is recorded at once; filing the copy in Sent happens outside the job;
 * - a connection lost after the message was handed over, with no answer, leaves the draft
 *   `unknown` instead of sending again, unless Sent shows the message arrived;
 * - a run that finds an expired lease (the process died mid-send) looks for the Message-ID in
 *   Sent first, and sends again only when Sent was checked and does not have it.
 * The scheduled sync picks up drafts whose job was lost and copies Sent missed.
 */
import { Readable } from "node:stream"
import type {
  ComponentDatabase,
  ComponentJobs,
  ComponentLogger,
  ComponentNotifications,
  ComponentSecrets,
  ComponentUsers,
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
  readonly users: ComponentUsers
  readonly notifications: ComponentNotifications
  readonly dialer: Dialer
  readonly sessions: Sessions
  readonly limits: MailLimits
  readonly timings: MailTimings
  readonly log: ComponentLogger
  readonly draftChanged: (account: Account, draftId: string) => Promise<void>
  /** Marks the answered message, as a local action sent to the server later. */
  readonly markAnswered: (account: Account, messageId: string) => Promise<void>
}

const enqueueSend = (deps: OutboxDeps, draftId: string, at: Date): Promise<void> =>
  deps.jobs.enqueue(SEND_JOB, { draftId }, { startAfter: at, singletonKey: `send:${draftId}` })

/** Queues a draft; it leaves once the undo window has passed. Null when it cannot be sent now. */
export const queueDraft = async (deps: OutboxDeps, draftId: string): Promise<Draft | null> => {
  const [row] = await deps.db.query<DraftRow>(
    `update drafts set state = 'queued', send_at = now() + $2 * interval '1 millisecond', attempts = 0,
                       last_error = null, lease_until = null, rejected = '{}', updated_at = now()
      where id = $1 and state in ('draft', 'failed', 'unknown') returning *`,
    [draftId, deps.timings.undoMs],
  )
  if (row === undefined) return null
  const draft = toDraft(row)
  await enqueueSend(deps, draftId, draft.sendAt ?? new Date())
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

type Claim =
  | { readonly kind: "claimed"; readonly draft: Draft; readonly recovered: boolean }
  | { readonly kind: "later"; readonly at: Date }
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
    if (draft.state === "queued" && !row.due) {
      return { kind: "later", at: draft.sendAt ?? new Date() }
    }
    // Another run holds it; when that run dies, the scheduled sync finds the expired lease.
    if (draft.state === "sending" && !row.expired) return { kind: "done" }
    if (draft.state !== "queued" && draft.state !== "sending") return { kind: "done" }
    const [claimed] = await tx.query<DraftRow>(
      `update drafts set state = 'sending', lease_until = now() + $2 * interval '1 millisecond',
                         attempts = attempts + 1, updated_at = now()
        where id = $1 returning *`,
      [draftId, deps.timings.sendLeaseMs],
    )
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

/** Whether Sent holds the message: true or false when the server answered, null when it could not. */
const inSent = async (
  deps: OutboxDeps,
  account: Account,
  messageId: string,
): Promise<boolean | null> => {
  const sent = await folderByRole(deps.db, account.id, "sent")
  if (sent === null) return null
  try {
    return await deps.sessions.of(account).run(
      async (client: ImapFlow) => {
        const lock = await client.getMailboxLock(sent.path, { description: "outbox" })
        try {
          const found = await client.search(
            { header: { "message-id": `<${messageId}>` } },
            { uid: true, strict: true },
          )
          if (!Array.isArray(found)) return null
          return found.length > 0
        } finally {
          lock.release()
        }
      },
      { waitMs: deps.timings.requestWaitMs },
    )
  } catch {
    return null
  }
}

/** The SMTP answer's code, when there was one. */
const responseCode = (error: unknown): number =>
  typeof error === "object" && error !== null && "responseCode" in error
    ? Number(error.responseCode)
    : 0

const tell = async (
  deps: OutboxDeps,
  account: Account,
  draft: Draft,
  title: string,
  body: string,
) => {
  await deps.notifications
    .send({
      userId: account.userId,
      title,
      body: body.slice(0, 2000),
      path: `/compose/${draft.id}`,
      groupKey: `mail:${account.id}:outbox`,
    })
    .catch((error: unknown) =>
      deps.log.warn("Could not notify about a message", {
        accountId: account.id,
        error: String(error),
      }),
    )
}

const subjectOf = (draft: Draft) => (draft.subject.trim() === "" ? "(no subject)" : draft.subject)

const settle = async (
  deps: OutboxDeps,
  account: Account,
  draft: Draft,
  state: "failed" | "unknown",
  reason: string,
) => {
  await deps.db.query(
    `update drafts set state = $2, lease_until = null, last_error = $3, updated_at = now() where id = $1`,
    [draft.id, state, reason],
  )
  await deps.draftChanged(account, draft.id)
  await tell(
    deps,
    account,
    draft,
    state === "failed" ? "A message was not sent" : "A message may not have been sent",
    `${subjectOf(draft)}: ${reason}`,
  )
}

/**
 * Files the sent message in Sent when the provider does not, outside the send job; the
 * scheduled sync retries what did not get there.
 */
export const fileInSent = async (deps: OutboxDeps, draftId: string): Promise<void> => {
  const [row] = await deps.db.query<DraftRow>(
    `select * from drafts where id = $1 and state = 'sent' and not sent_copy_done`,
    [draftId],
  )
  if (row === undefined) return
  const draft = toDraft(row)
  const account = await accountById(deps.db, draft.accountId)
  const sent = account === null ? null : await folderByRole(deps.db, account.id, "sent")
  if (account === null || sent === null || account.sentCopy !== "append") {
    await deps.db.transaction(async (tx) => {
      await tx.query(`update drafts set sent_copy_done = true where id = $1`, [draft.id])
      await tx.query(`delete from draft_attachments where draft_id = $1`, [draft.id])
    })
    return
  }
  // Sent may already have it: a copy filed before a crash, or by the provider after all.
  if ((await inSent(deps, account, draft.messageId)) !== true) {
    const message = await outgoing(deps, account, draft)
    const raw = await buildRaw(message, true)
    await deps.sessions
      .of(account)
      .run((client) => client.append(sent.path, raw, ["\\Seen"], message.date))
  }
  await deps.db.transaction(async (tx) => {
    await tx.query(`update drafts set sent_copy_done = true where id = $1`, [draft.id])
    await tx.query(`delete from draft_attachments where draft_id = $1`, [draft.id])
  })
  deps.sessions.of(account).requestSyncAll()
}

const finish = async (
  deps: OutboxDeps,
  account: Account,
  draft: Draft,
  rejected: ReadonlyArray<string>,
): Promise<void> => {
  await deps.db.query(
    `update drafts set state = 'sent', lease_until = null, last_error = null, rejected = $2::text[],
                       updated_at = now()
      where id = $1`,
    [draft.id, rejected],
  )
  if (draft.sourceMessageId !== null && draft.mode !== "forward") {
    await deps.markAnswered(account, draft.sourceMessageId).catch((error: unknown) => {
      deps.log.warn("Could not mark the answered message", {
        accountId: account.id,
        error: String(error),
      })
    })
  }
  await deps.draftChanged(account, draft.id)
  if (rejected.length > 0) {
    await tell(
      deps,
      account,
      draft,
      "Some recipients did not get a message",
      `${subjectOf(draft)}: refused for ${rejected.join(", ")}`,
    )
  }
  void fileInSent(deps, draft.id).catch((error: unknown) =>
    deps.log.warn("Sent mail could not be filed in Sent yet", {
      accountId: account.id,
      error: String(error),
    }),
  )
}

/** The `send` job. It ends normally except when the database itself fails. */
export const runSendJob = async (deps: OutboxDeps, data: unknown): Promise<void> => {
  const draftId =
    typeof data === "object" && data !== null && "draftId" in data ? String(data.draftId) : ""
  const claimed = await claim(deps, draftId)
  if (claimed.kind === "done") return
  if (claimed.kind === "later") {
    await enqueueSend(deps, draftId, claimed.at)
    return
  }
  const draft = claimed.draft
  const account = await accountById(deps.db, draft.accountId)
  if (account === null) return
  if ((await deps.users.get(account.userId)) === null) {
    await deps.db.query(
      `update drafts set state = 'failed', lease_until = null, last_error = $2 where id = $1`,
      [draft.id, "The account's owner is no longer an active member"],
    )
    return
  }
  // A run after the first may follow one whose answer was lost: Sent settles it when it can.
  if (claimed.recovered || draft.attempts > 1) {
    const found = await inSent(deps, account, draft.messageId)
    if (found === true) {
      await deps.db.query(
        `update drafts set smtp_accepted_at = now(), sent_copy_done = true where id = $1`,
        [draft.id],
      )
      await finish(deps, account, { ...draft, sentCopyDone: true }, [])
      return
    }
    if (found === null && claimed.recovered) {
      await settle(
        deps,
        account,
        draft,
        "unknown",
        "The send was interrupted; check Sent before sending again",
      )
      return
    }
  }
  let handedOver = false
  try {
    const message = await outgoing(deps, account, draft)
    const raw = await buildRaw(message, false)
    const body = Readable.from([raw])
    body.once("end", () => {
      handedOver = true
    })
    const transport = await smtpTransport(
      deps.dialer,
      account.smtp,
      await loadAuth(deps.secrets, account),
    )
    let info: { rejected?: ReadonlyArray<unknown> | undefined }
    try {
      info = await transport.sendMail({
        envelope: { from: account.email, to: envelopeRecipients(message) },
        raw: body,
      })
    } finally {
      transport.close()
    }
    await deps.db.query(`update drafts set smtp_accepted_at = now() where id = $1`, [draft.id])
    const rejected = (info.rejected ?? []).map((entry) =>
      typeof entry === "string"
        ? entry
        : typeof entry === "object" && entry !== null && "address" in entry
          ? String(entry.address)
          : String(entry),
    )
    await finish(deps, account, { ...draft, smtpAcceptedAt: new Date() }, rejected)
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 300) : "Sending failed"
    const code = responseCode(error)
    if (handedOver && code === 0) {
      // The server had the whole message and its answer never came: it may have gone out.
      await settle(
        deps,
        account,
        draft,
        "unknown",
        "The connection was lost after the message was handed over",
      )
      return
    }
    if ((code >= 500 && code < 600) || draft.attempts >= deps.limits.sendAttempts) {
      await settle(deps, account, draft, "failed", reason)
      return
    }
    const delay = Math.min(deps.timings.sendRetryMs * 2 ** (draft.attempts - 1), 10 * 60_000)
    const at = new Date(Date.now() + delay)
    await deps.db.query(
      `update drafts set state = 'queued', send_at = $2, lease_until = null, last_error = $3, updated_at = now()
        where id = $1`,
      [draft.id, at, reason],
    )
    await deps.draftChanged(account, draft.id)
    await enqueueSend(deps, draft.id, at)
  }
}

/**
 * For the scheduled sync: sends again what lost its job (a crash between queueing and enqueueing,
 * an expired lease) and files sent copies that did not reach Sent.
 */
export const sweepOutbox = async (deps: OutboxDeps): Promise<void> => {
  const stuck = await deps.db.query<{ id: string }>(
    `select id from drafts
      where (state = 'queued' and send_at < now() - interval '1 minute')
         or (state = 'sending' and lease_until < now())`,
  )
  for (const { id } of stuck) await enqueueSend(deps, id, new Date())
  const uncopied = await deps.db.query<{ id: string }>(
    `select d.id from drafts d join accounts a on a.id = d.account_id
      where d.state = 'sent' and not d.sent_copy_done and d.updated_at > now() - interval '1 day'`,
  )
  // Not awaited: filing waits for the account's connection, and jobs run one at a time.
  for (const { id } of uncopied) {
    void fileInSent(deps, id).catch((error: unknown) =>
      deps.log.warn("Sent mail could not be filed in Sent yet", {
        draftId: id,
        error: String(error),
      }),
    )
  }
}
