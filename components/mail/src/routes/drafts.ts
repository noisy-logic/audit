/** Writing: drafts, replies and forwards, attachments, send with undo. */
import type { MailContext } from "../context.ts"
import { type ComposeMode, startFrom } from "../compose/compose.ts"
import { queueDraft, undoSend } from "../compose/outbox.ts"
import { HttpError, json, notFound, readBody, readJson, router } from "../http/respond.ts"
import {
  array,
  isUuid,
  mailbox,
  type MailboxInput,
  object,
  oneOf,
  optional,
  string,
  uuid,
} from "../http/validate.ts"
import { accountById, ownedAccount, type Account } from "../store/accounts.ts"
import { type Draft, type DraftRow, draftView, ownedDraft, toDraft } from "../store/drafts.ts"
import { ownedMessage, recipientsOf } from "../store/messages.ts"
import { streamPart } from "./messages.ts"

const addresses = array(mailbox, 100)
const subject = string({ max: 998, pattern: /^[^\r\n]*$/ })
const text = string({ max: 2 * 1024 * 1024 })
const html = string({ max: 4 * 1024 * 1024 })

const createBody = object({
  accountId: optional(uuid),
  reply: optional(object({ messageId: uuid, mode: oneOf("reply", "reply_all", "forward") })),
  to: optional(addresses),
  cc: optional(addresses),
  bcc: optional(addresses),
  subject: optional(subject),
  text: optional(text),
  html: optional(html),
})

const updateBody = object({
  to: optional(addresses),
  cc: optional(addresses),
  bcc: optional(addresses),
  subject: optional(subject),
  text: optional(text),
  html: optional(html),
})

const EDITABLE = new Set(["draft", "failed", "unknown"])

const jsonOrNull = (value: ReadonlyArray<MailboxInput> | undefined): string | null =>
  value === undefined ? null : JSON.stringify(value)

const readCapped = async (stream: ReadableStream<Uint8Array>, max: number): Promise<Buffer> => {
  const chunks: Array<Uint8Array> = []
  let total = 0
  for await (const chunk of stream) {
    total += chunk.byteLength
    if (total > max) {
      await stream.cancel().catch(() => {})
      throw new HttpError(413, "too_large", "Attachments are larger than a message may carry")
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export const draftRoutes = (ctx: MailContext): void => {
  const { host } = ctx
  const route = router(host)

  const answer = async (draft: Draft, status = 200) =>
    json({ draft: await draftView(host.db, draft) }, status)

  const changed = async (account: Account, draft: Draft) =>
    ctx.publish.drafts(account.userId, account.id, draft.id)

  route("GET", "/drafts", async ({ user, query }) => {
    const accountId = query.get("accountId")
    if (accountId !== null) await ownedAccount(host.db, user.id, accountId)
    const rows = await host.db.query<DraftRow>(
      `select d.* from drafts d join accounts a on a.id = d.account_id
        where a.user_id = $1 and ($2::uuid is null or d.account_id = $2)
          and (d.state <> 'sent' or d.updated_at > now() - interval '1 day')
        order by d.updated_at desc, d.id desc limit 200`,
      [user.id, accountId],
    )
    return json({ drafts: await Promise.all(rows.map((row) => draftView(host.db, toDraft(row)))) })
  })

  route("GET", "/drafts/:draftId", async ({ user, params }) =>
    answer(await ownedDraft(host.db, user.id, params["draftId"])),
  )

  route("POST", "/drafts", async ({ request, user }) => {
    const body = await readJson(request, createBody)
    const source =
      body.reply === undefined ? null : await ownedMessage(host.db, user.id, body.reply.messageId)
    const account =
      source === null
        ? await ownedAccount(host.db, user.id, body.accountId)
        : await ownedAccount(host.db, user.id, source.account_id)
    if (body.accountId !== undefined && body.accountId !== account.id) {
      throw new HttpError(400, "invalid", "accountId does not match the message replied to")
    }
    const mode: ComposeMode | null = body.reply?.mode ?? null
    const start =
      source === null || mode === null
        ? null
        : startFrom(
            {
              messageId: source.message_id,
              refs: source.refs,
              subject: source.subject,
              fromName: source.from_name,
              fromAddress: source.from_address,
              ...recipientsOf(source),
              sentAt: source.sent_at === null ? null : new Date(source.sent_at),
              text: source.body_text ?? source.snippet,
            },
            mode,
            account.email,
          )
    const domain = account.email.slice(account.email.lastIndexOf("@") + 1)
    const id = crypto.randomUUID()
    const [row] = await host.db.query<DraftRow>(
      `insert into drafts (id, account_id, to_addresses, cc_addresses, bcc_addresses, subject, body_text, body_html,
                           compose_mode, source_message_id, in_reply_to, refs, message_id)
       values ($1, $2, $3::text::jsonb, $4::text::jsonb, $5::text::jsonb, $6, $7, $8, $9, $10, $11, $12::text[], $13) returning *`,
      [
        id,
        account.id,
        JSON.stringify(body.to ?? start?.to ?? []),
        JSON.stringify(body.cc ?? start?.cc ?? []),
        JSON.stringify(body.bcc ?? []),
        body.subject ?? start?.subject ?? "",
        body.text ?? start?.text ?? "",
        body.html ?? null,
        mode,
        source?.id ?? null,
        start?.inReplyTo ?? null,
        start?.refs ?? [],
        `${crypto.randomUUID()}@${domain}`,
      ],
    )
    const draft = toDraft(row!)
    if (source !== null && mode === "forward") {
      // Forwarded files are copied now, so the forward does not depend on the original staying.
      const parts = await host.db.query<{
        part: string
        filename: string
        mime_type: string
        size: number
      }>(
        `select part, filename, mime_type, size from attachments where message_id = $1 and not inline order by part`,
        [source.id],
      )
      let total = 0
      // A forward carries every file or none: a missing, failed or oversized one fails it.
      const copy = async (part: { readonly part: string }): Promise<Buffer> => {
        const room = ctx.limits.draftAttachmentBytes - total
        const stream = await streamPart(ctx, source, part.part, room)
        if (stream === null) {
          throw new HttpError(409, "not_on_server", "An attached file is no longer on the server")
        }
        try {
          return await readCapped(stream, room)
        } catch (error) {
          if (error instanceof HttpError) throw error
          throw new HttpError(
            413,
            "too_large",
            "The attached files are larger than a message may carry",
          )
        }
      }
      for (const part of parts) {
        const content = await copy(part).catch(async (error: unknown) => {
          await host.db.query(`delete from drafts where id = $1`, [draft.id])
          throw error
        })
        total += content.byteLength
        await host.db.query(
          `insert into draft_attachments (id, draft_id, filename, mime_type, size, content) values ($1, $2, $3, $4, $5, $6)`,
          [
            crypto.randomUUID(),
            draft.id,
            part.filename || "attachment",
            part.mime_type,
            content.byteLength,
            content,
          ],
        )
      }
    }
    await changed(account, draft)
    return answer(draft, 201)
  })

  route("PATCH", "/drafts/:draftId", async ({ request, user, params }) => {
    const draft = await ownedDraft(host.db, user.id, params["draftId"])
    const body = await readJson(request, updateBody)
    const [row] = await host.db.query<DraftRow>(
      `update drafts set to_addresses = coalesce($2::text::jsonb, to_addresses), cc_addresses = coalesce($3::text::jsonb, cc_addresses),
                         bcc_addresses = coalesce($4::text::jsonb, bcc_addresses), subject = coalesce($5, subject),
                         body_text = coalesce($6, body_text), body_html = case when $8 then $7 else body_html end,
                         state = 'draft', last_error = null, updated_at = now()
        where id = $1 and state in ('draft', 'failed', 'unknown') returning *`,
      [
        draft.id,
        jsonOrNull(body.to),
        jsonOrNull(body.cc),
        jsonOrNull(body.bcc),
        body.subject ?? null,
        body.text ?? null,
        body.html ?? null,
        body.html !== undefined,
      ],
    )
    if (row === undefined) throw new HttpError(409, "not_editable", "The message is being sent")
    const updated = toDraft(row)
    const account = await accountById(host.db, updated.accountId)
    if (account !== null) await changed(account, updated)
    return answer(updated)
  })

  route("DELETE", "/drafts/:draftId", async ({ user, params }) => {
    const draft = await ownedDraft(host.db, user.id, params["draftId"])
    const deleted = await host.db.query(
      `delete from drafts where id = $1 and state in ('draft', 'failed', 'unknown', 'sent') returning id`,
      [draft.id],
    )
    if (deleted.length === 0) throw new HttpError(409, "not_editable", "Undo the send first")
    const account = await accountById(host.db, draft.accountId)
    if (account !== null) await changed(account, draft)
    return new Response(null, { status: 204 })
  })

  route(
    "POST",
    "/drafts/:draftId/attachments",
    async ({ request, user, params, query }) => {
      const draft = await ownedDraft(host.db, user.id, params["draftId"])
      if (!EDITABLE.has(draft.state))
        throw new HttpError(409, "not_editable", "The message is being sent")
      const filename = (query.get("filename") ?? "").replace(/[\r\n"\\/\0]/g, "_").slice(0, 255)
      if (filename === "") throw new HttpError(400, "invalid", "filename is required")
      const declared = (request.headers.get("content-type") ?? "")
        .split(";")[0]!
        .trim()
        .toLowerCase()
      const mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(declared) ? declared : "application/octet-stream"
      const content = await readBody(request, ctx.limits.draftAttachmentBytes)
      const id = crypto.randomUUID()
      // State and room are checked again with the draft locked, after the (possibly slow) upload:
      // a send or a parallel upload may have come first.
      await host.db.transaction(async (tx) => {
        const [locked] = await tx.query<{ state: string }>(
          `select state from drafts where id = $1 for update`,
          [draft.id],
        )
        if (locked === undefined || !EDITABLE.has(locked.state)) {
          throw new HttpError(409, "not_editable", "The message is being sent")
        }
        const [used] = await tx.query<{ total: string | number | null }>(
          `select sum(size) as total from draft_attachments where draft_id = $1`,
          [draft.id],
        )
        if (Number(used?.total ?? 0) + content.byteLength > ctx.limits.draftAttachmentBytes) {
          throw new HttpError(413, "too_large", "Attachments are larger than a message may carry")
        }
        await tx.query(
          `insert into draft_attachments (id, draft_id, filename, mime_type, size, content) values ($1, $2, $3, $4, $5, $6)`,
          [id, draft.id, filename, mimeType, content.byteLength, content],
        )
        await tx.query(`update drafts set updated_at = now() where id = $1`, [draft.id])
      })
      return json({ attachment: { id, filename, mimeType, size: content.byteLength } }, 201)
    },
    { maxBodyBytes: ctx.limits.draftAttachmentBytes + 64 * 1024 },
  )

  route("DELETE", "/drafts/:draftId/attachments/:attachmentId", async ({ user, params }) => {
    const draft = await ownedDraft(host.db, user.id, params["draftId"])
    if (!EDITABLE.has(draft.state))
      throw new HttpError(409, "not_editable", "The message is being sent")
    if (!isUuid(params["attachmentId"])) throw notFound()
    const deleted = await host.db.query(
      `delete from draft_attachments where id = $1 and draft_id = $2 returning id`,
      [params["attachmentId"], draft.id],
    )
    if (deleted.length === 0) throw notFound()
    return new Response(null, { status: 204 })
  })

  route("POST", "/drafts/:draftId/send", async ({ user, params }) => {
    const draft = await ownedDraft(host.db, user.id, params["draftId"])
    const recipients = draft.to.length + draft.cc.length + draft.bcc.length
    if (recipients === 0) throw new HttpError(400, "no_recipients", "Add at least one recipient")
    if (recipients > ctx.limits.recipients) {
      throw new HttpError(400, "too_many_recipients", `At most ${ctx.limits.recipients} recipients`)
    }
    const queued = await queueDraft(ctx.outbox, draft.id)
    if (queued === null)
      throw new HttpError(409, "not_editable", "The message is already being sent")
    const account = await accountById(host.db, queued.accountId)
    if (account !== null) await changed(account, queued)
    return answer(queued, 202)
  })

  route("POST", "/drafts/:draftId/undo", async ({ user, params }) => {
    const draft = await ownedDraft(host.db, user.id, params["draftId"])
    const undone = await undoSend(host.db, draft.id)
    if (undone === null) throw new HttpError(409, "too_late", "The message has already left")
    const account = await accountById(host.db, undone.accountId)
    if (account !== null) await changed(account, undone)
    return answer(undone)
  })
}
