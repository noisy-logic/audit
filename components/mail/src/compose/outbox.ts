/**
 * The outbox. Sending queues the draft for `undoMs` (undo moves it back to a draft), then a
 * `send` job delivers it. Jobs are at-least-once and run one at a time per component, so:
 * - a run claims the draft (`queued` to `sending`, attempt n) with a lease; a duplicate run does
 *   nothing, and every later change is fenced by state and attempt, so a run that lost its
 *   claim changes nothing;
 * - the SMTP conversation is destroyed after `sendDeadlineMs` or when the job's signal aborts,
 *   both well inside the lease;
 * - a temporary failure schedules the next attempt itself, with backoff, and the job ends
 *   normally; after `sendAttempts` the draft fails and the person is told;
 * - SMTP acceptance is recorded at once, and a later run that finds it only settles the draft;
 *   filing the copy in Sent happens outside the job;
 * - a connection lost after the message was handed over, with no answer, leaves the draft
 *   `unknown` instead of sending again;
 * - a run that finds an expired lease after the previous run began talking to the server looks
 *   for the Message-ID in Sent. Found: sent. Not found sends again only where the provider files
 *   sent mail itself; where Mail files it, Sent proves nothing and the draft becomes `unknown`.
 * The scheduled sync picks up drafts whose job was lost and copies Sent missed.
 */
import { Readable } from "node:stream"
import type {
  ComponentDatabase,
  ComponentJobs,
  ComponentLogger,
  ComponentNotifications,
  ComponentSecrets,
  ComponentPeople,
} from "@audit/component-sdk/server"
import type { ImapFlow } from "imapflow"
import { loadAuth } from "../accounts/auth.ts"
import { type Dialer, smtpSend } from "../accounts/connect.ts"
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
  readonly users: ComponentPeople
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
                       last_error = null, lease_until = null, rejected = '{}', smtp_started_at = null,
                       smtp_accepted_at = null, sent_copy_done = false, updated_at = now()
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

/**
 * Updates the draft only while this run still holds it: the state is `sending` and the attempt
 * is this run's. `set` numbers `params` from `$3`. False when another run took over.
 */
const owned = async (
  deps: OutboxDeps,
  draft: Draft,
  set: string,
  params: ReadonlyArray<unknown> = [],
): Promise<boolean> => {
  const rows = await deps.db.query<{ id: string }>(
    `update drafts set ${set}, updated_at = now()
      where id = $1 and state = 'sending' and attempts = $2 returning id`,
    [draft.id, draft.attempts, ...params],
  )
  return rows.length > 0
}

const settle = async (
  deps: OutboxDeps,
  account: Account,
  draft: Draft,
  state: "failed" | "unknown",
  reason: string,
) => {
  if (
    !(await owned(deps, draft, `state = $3, lease_until = null, last_error = $4`, [state, reason]))
  ) {
    return
  }
  await deps.draftChanged(account, draft.id)
  await tell(
    deps,
    account,
    draft,
    state === "failed" ? "A message was not sent" : "A message may not have been sent",
    `${subjectOf(draft)}: ${reason}`,
  )
}

const copyDone = (deps: OutboxDeps, draftId: string) =>
  deps.db.transaction(async (tx) => {
    await tx.query(`update drafts set sent_copy_done = true where id = $1`, [draftId])
    await tx.query(`delete from draft_attachments where draft_id = $1`, [draftId])
  })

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
  if (
    account === null ||
    sent === null ||
    account.sentCopy !== "append" ||
    // Someone who left opens no more connections; the copy is given up.
    (await deps.users.get(account.userId)) === null
  ) {
    await copyDone(deps, draft.id)
    return
  }
  const message = await outgoing(deps, account, draft)
  const raw = await buildRaw(message, true)
  // One task looks and files, so two filings of one draft (the send's and the scheduled sync's)
  // run one after the other on the account's connection and the second finds the first's copy.
  await deps.sessions.of(account).run(async (client) => {
    const lock = await client.getMailboxLock(sent.path, { description: "file in Sent" })
    try {
      const found = await client.search(
        { header: { "message-id": `<${draft.messageId}>` } },
        { uid: true, strict: true },
      )
      if (!Array.isArray(found)) throw new Error("The mail server did not answer a search")
      // Sent may already have it: a copy filed before a crash, or by the provider after all.
      if (found.length === 0) await client.append(sent.path, raw, ["\\Seen"], message.date)
    } finally {
      lock.release()
    }
  })
  await copyDone(deps, draft.id)
  deps.sessions.of(account).requestSyncAll()
}

/** Settles a draft the server took; `inSent` when Sent already holds it. */
const finish = async (
  deps: OutboxDeps,
  account: Account,
  draft: Draft,
  rejected: ReadonlyArray<string>,
  inSentAlready: boolean,
): Promise<void> => {
  if (
    !(await owned(
      deps,
      draft,
      `state = 'sent', lease_until = null, last_error = null, rejected = $3::text[]`,
      [rejected],
    ))
  ) {
    return
  }
  if (inSentAlready) await copyDone(deps, draft.id)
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
  if (inSentAlready) return
  void fileInSent(deps, draft.id).catch((error: unknown) =>
    deps.log.warn("Sent mail could not be filed in Sent yet", {
      accountId: account.id,
      error: String(error),
    }),
  )
}

/** SMTP accepted the message: a fact, recorded whichever run holds the draft. */
const recordAccepted = (deps: OutboxDeps, draftId: string) =>
  deps.db.query(
    `update drafts set smtp_accepted_at = now() where id = $1 and smtp_accepted_at is null`,
    [draftId],
  )

/**
 * The `send` job. It ends normally except when the database itself fails. The SMTP conversation
 * ends when `signal` aborts or after `sendDeadlineMs`, well inside the lease, so two runs never
 * talk to the server for one draft at the same time.
 */
export const runSendJob = async (
  deps: OutboxDeps,
  data: unknown,
  signal: AbortSignal,
): Promise<void> => {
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
  // An earlier run got the server's acceptance on record before it died.
  if (draft.smtpAcceptedAt !== null) {
    await finish(deps, account, draft, draft.rejected, false)
    return
  }
  if ((await deps.users.get(account.userId)) === null) {
    await owned(deps, draft, `state = 'failed', lease_until = null, last_error = $3`, [
      "The account's owner is no longer an active member",
    ])
    return
  }
  // The run before died while talking to the server: the message may have gone out.
  if (claimed.recovered && draft.smtpStartedAt !== null) {
    const found = await inSent(deps, account, draft.messageId)
    if (found === true) {
      await recordAccepted(deps, draft.id)
      await finish(deps, account, draft, [], true)
      return
    }
    // Only where the provider files every sent message does "not in Sent" mean "not sent".
    if (found === null || account.sentCopy === "append") {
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
    if (signal.aborted) throw new Error("The send job was stopped")
    if (!(await owned(deps, draft, `smtp_started_at = now()`))) return
    const message = await outgoing(deps, account, draft)
    const raw = await buildRaw(message, false)
    const body = Readable.from([raw])
    body.once("end", () => {
      handedOver = true
    })
    const info = await smtpSend(
      deps.dialer,
      account.smtp,
      await loadAuth(deps.secrets, account),
      { from: account.email, to: envelopeRecipients(message) },
      body,
      AbortSignal.any([signal, AbortSignal.timeout(deps.timings.sendDeadlineMs)]),
    )
    await recordAccepted(deps, draft.id)
    await finish(deps, account, draft, info.rejected, false)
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
    const requeued = await owned(
      deps,
      draft,
      `state = 'queued', send_at = $3, lease_until = null, last_error = $4, smtp_started_at = null`,
      [at, reason],
    )
    if (!requeued) return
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
