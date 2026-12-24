/** Reading: thread lists, threads, messages with their safe document, attachments, actions, search. */
import { htmlText } from "../mail/parse.ts"
import type { ImapFlow, MailboxObject } from "imapflow"
import { ACTIONS, applyLocally } from "../actions.ts"
import type { MailContext } from "../context.ts"
import { documentPolicy, mailDocument, sanitizeMailHtml, textDocument } from "../html/sanitize.ts"
import {
  cursorParam,
  encodeCursor,
  HttpError,
  json,
  limitParam,
  notFound,
  readJson,
  router,
} from "../http/respond.ts"
import { array, isUuid, object, oneOf, optional, uuid } from "../http/validate.ts"
import { signToken } from "../media/signing.ts"
import { accountById, ownedAccount } from "../store/accounts.ts"
import { folderById, ownedFolder } from "../store/folders.ts"
import {
  folderThreads,
  type MessageRow,
  ownedMessage,
  recipientsOf,
  SUMMARY_COLUMNS,
  summaryOf,
} from "../store/messages.ts"
import { fetchBody } from "../sync/sync.ts"
import { searchMessages } from "../search.ts"

const actionBody = object({
  messageIds: array(uuid, 500),
  action: oneOf(...ACTIONS),
  folderId: optional(uuid),
})

interface AttachmentRow {
  id: string
  message_id: string
  part: string
  filename: string
  mime_type: string
  size: number
  content_id: string | null
  inline: boolean
}

/** `attachment; filename=…` with an ASCII fallback and the UTF-8 name (RFC 6266). */
export const attachmentDisposition = (kind: "attachment" | "inline", filename: string): string => {
  const name = filename === "" ? "attachment" : filename
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_")
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/** The longest a download may keep its account's connection, whatever the reader does. */
const STREAM_MAX_MS = 30 * 60_000

/**
 * Streams one body part from IMAP, failing (not cutting short) one larger than `maxBytes`. The
 * account's connection stays with the download until the stream ends, the reader cancels or
 * stops reading for `streamIdleMs`, the session stops, or 30 minutes pass.
 */
export const streamPart = async (
  ctx: MailContext,
  message: {
    readonly account_id: string
    readonly folder_id: string
    readonly uid: string | number | null
  },
  part: string,
  maxBytes: number,
): Promise<ReadableStream<Uint8Array> | null> => {
  const account = await accountById(ctx.host.db, message.account_id)
  const folder = await folderById(ctx.host.db, message.folder_id)
  if (account === null || folder === null || message.uid === null) return null
  const session = ctx.sessions.of(account)
  return session.runHeld(
    async (client: ImapFlow) => {
      const lock = await client.getMailboxLock(folder.path, { description: "download" })
      let released = false
      const release = () => {
        if (!released) lock.release()
        released = true
      }
      try {
        if ((client.mailbox as MailboxObject).uidValidity !== folder.uidvalidity) {
          release()
          return { value: null, hold: Promise.resolve() }
        }
        // One byte over the limit tells a part that is too large from one that fits exactly.
        const download = await client.download(String(message.uid), part, {
          uid: true,
          decodeText: false,
          maxBytes: maxBytes + 1,
        })
        if (download.content === undefined) {
          release()
          return { value: null, hold: Promise.resolve() }
        }
        const content = download.content
        const chunks = content[Symbol.asyncIterator]() as AsyncIterator<Buffer>
        const { promise: hold, resolve } = Promise.withResolvers<void>()
        const started = Date.now()
        let lastRead = started
        let sent = 0
        let ended = false
        const end = () => {
          if (ended) return
          ended = true
          clearInterval(watch)
          forget()
          content.destroy()
          release()
          resolve()
        }
        const forget = session.whenStopped(end)
        const watch = setInterval(
          () => {
            const now = Date.now()
            if (now - lastRead > ctx.timings.streamIdleMs || now - started > STREAM_MAX_MS) end()
          },
          Math.min(ctx.timings.streamIdleMs / 2, 5_000),
        )
        const stream = new ReadableStream<Uint8Array>({
          pull: async (controller) => {
            lastRead = Date.now()
            try {
              const next = await chunks.next()
              if (next.done === true || ended) {
                controller.close()
                end()
                return
              }
              sent += next.value.byteLength
              if (sent > maxBytes) {
                controller.error(new Error("The part is larger than the limit"))
                end()
                return
              }
              controller.enqueue(new Uint8Array(next.value))
            } catch (error) {
              controller.error(error)
              end()
            }
          },
          cancel: () => end(),
        })
        return { value: stream, hold }
      } catch (error) {
        release()
        throw error
      }
    },
    { waitMs: ctx.timings.requestWaitMs },
  )
}

export const RASTER = /^image\/(png|jpeg|gif|webp|avif|bmp)$/

const ROLES: ReadonlyArray<string> = ["inbox", "sent", "drafts", "archive", "trash", "junk"]

/**
 * The message document's sandbox. Scripts, forms and top navigation are never allowed; links
 * open in a new tab outside the sandbox. Only in the app's own frame does the document keep the
 * app's origin, so the page can read its size; opened directly or framed anywhere else it gets
 * an opaque origin.
 */
const sandboxFor = (request: Request): string => {
  const framedByApp =
    request.headers.get("sec-fetch-dest") === "iframe" &&
    request.headers.get("sec-fetch-site") === "same-origin"
  return framedByApp
    ? "sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox"
    : "sandbox allow-popups allow-popups-to-escape-sandbox"
}

export const messageRoutes = (ctx: MailContext): void => {
  const { host } = ctx
  const route = router(host)

  const threadPage = async (folderIds: ReadonlyArray<string>, query: URLSearchParams) => {
    const limit = limitParam(query, 50, 100)
    const threads =
      folderIds.length === 0
        ? []
        : await folderThreads(host.db, folderIds, cursorParam(query), limit)
    const last = threads.at(-1)
    return json({
      threads,
      nextCursor:
        threads.length === limit && last !== undefined
          ? encodeCursor({ at: new Date(last.latest.receivedAt), id: last.latest.id })
          : null,
    })
  }

  route("GET", "/folders/:folderId/threads", async ({ user, params, query }) => {
    const folder = await ownedFolder(host.db, user.id, params["folderId"])
    return threadPage([folder.id], query)
  })

  // Every account's folder with one role, as one list: the unified inbox.
  route("GET", "/threads", async ({ user, query }) => {
    const role = query.get("role")
    if (role === null || !ROLES.includes(role)) {
      throw new HttpError(400, "invalid", `role must be one of ${ROLES.join(", ")}`)
    }
    const folders = await host.db.query<{ id: string }>(
      `select f.id from folders f join accounts a on a.id = f.account_id
        where a.user_id = $1 and f.role = $2`,
      [user.id, role],
    )
    return threadPage(
      folders.map((folder) => folder.id),
      query,
    )
  })

  // Unread mail in the person's inboxes, for the badge.
  route("GET", "/unread", async ({ user }) => {
    const rows = await host.db.query<{ account_id: string; count: string | number }>(
      `select a.id as account_id,
              (select count(*) from messages m
                where m.view_folder_id = f.id and not m.seen and not m.hidden) as count
         from accounts a join folders f on f.account_id = a.id and f.role = 'inbox'
        where a.user_id = $1
        order by a.created_at, a.id`,
      [user.id],
    )
    const byAccount = rows.map((row) => ({ accountId: row.account_id, count: Number(row.count) }))
    return json({ count: byAccount.reduce((sum, entry) => sum + entry.count, 0), byAccount })
  })

  route("GET", "/folders/:folderId/messages", async ({ user, params, query }) => {
    const folder = await ownedFolder(host.db, user.id, params["folderId"])
    const limit = limitParam(query, 50, 100)
    const cursor = cursorParam(query)
    const rows = await host.db.query<MessageRow>(
      `select ${SUMMARY_COLUMNS} from messages m
        where m.view_folder_id = $1 and not m.hidden and ($2::timestamptz is null or (m.received_at, m.id) < ($2::timestamptz, $3::uuid))
        order by m.received_at desc, m.id desc limit $4`,
      [folder.id, cursor?.at ?? null, cursor?.id ?? null, limit],
    )
    const last = rows.at(-1)
    return json({
      messages: rows.map(summaryOf),
      nextCursor:
        rows.length === limit && last !== undefined
          ? encodeCursor({ at: new Date(last.received_at), id: last.id })
          : null,
    })
  })

  route("GET", "/threads/:threadId", async ({ user, params }) => {
    const threadId = params["threadId"]
    if (!isUuid(threadId)) throw notFound()
    const rows = await host.db.query<MessageRow>(
      `select ${SUMMARY_COLUMNS} from messages m join accounts a on a.id = m.account_id
        where m.thread_id = $1 and a.user_id = $2 and not m.hidden
        order by coalesce(m.sent_at, m.received_at), m.id limit 500`,
      [threadId, user.id],
    )
    const first = rows[0]
    if (first === undefined) throw notFound()
    return json({ threadId, accountId: first.account_id, messages: rows.map(summaryOf) })
  })

  /**
   * The person's message with its body (fetched now if needed) and its safe document. Remote
   * images load with `?images=allow`; without `images`, when the account loads them always, or
   * when the person chose to for this sender and the receiving server verified the sender.
   */
  const render = async (userId: string, messageId: string | undefined, images: string | null) => {
    let row = await ownedMessage(host.db, userId, messageId)
    const verified = row.sender_verified === true
    const imagesAlways =
      verified &&
      (
        await host.db.query(`select 1 from sender_images where user_id = $1 and address = $2`, [
          userId,
          row.from_address.toLowerCase(),
        ])
      ).length > 0
    const owner = await accountById(host.db, row.account_id)
    const allowImages =
      images === "allow" || (images === null && (imagesAlways || owner?.remoteImages === "always"))
    if (!row.body_fetched && row.uid !== null && Number(row.size) <= ctx.limits.messageBytes) {
      const account = owner
      const folder = await folderById(host.db, row.folder_id)
      if (account !== null && folder !== null) {
        const uid = Number(row.uid)
        await ctx.sessions
          .of(account)
          .run((client) => fetchBody(ctx.sync, client, folder, { id: row.id, uid }), {
            waitMs: ctx.timings.requestWaitMs,
          })
        row = await ownedMessage(host.db, userId, row.id)
      }
    }
    const attachments = await host.db.query<AttachmentRow>(
      `select * from attachments where message_id = $1 order by part`,
      [row.id],
    )
    const expires = new Date(Date.now() + ctx.timings.imageUrlSeconds * 1000)
    const byCid = new Map(
      attachments
        .filter((entry) => entry.content_id !== null)
        .map((entry) => [entry.content_id!, entry]),
    )
    const sanitize = (html: string) => {
      try {
        return sanitizeMailHtml(
          html,
          {
            cid: (contentId) => {
              const attachment = byCid.get(contentId)
              if (attachment === undefined || !RASTER.test(attachment.mime_type)) return null
              const token = signToken(
                ctx.signingKey,
                { kind: "cid", userId, messageId: row.id, attachmentId: attachment.id },
                expires,
              )
              return `${ctx.imageOrigin}cid?t=${token}`
            },
            remote: (url) =>
              allowImages
                ? `${ctx.imageOrigin}img?t=${signToken(ctx.signingKey, { kind: "remote", userId, messageId: row.id, url }, expires)}`
                : null,
          },
          ctx.imageOrigin,
        )
      } catch (error) {
        // Whatever a crafted message does to the sanitiser, it opens, as text.
        host.log.warn("Mail HTML could not be sanitised; showing the text", {
          messageId: row.id,
          error: String(error),
        })
        return null
      }
    }
    const sanitized = row.body_html === null ? null : sanitize(row.body_html)
    const text = row.body_text ?? (row.body_html === null ? null : htmlText(row.body_html))
    const document =
      sanitized === null
        ? text === null
          ? null
          : textDocument(text, ctx.imageOrigin)
        : mailDocument(sanitized, ctx.imageOrigin)
    return {
      row,
      attachments,
      sanitized,
      document,
      allowImages,
      sender: { address: row.from_address, verified, imagesAlways },
    }
  }

  route("GET", "/messages/:messageId", async ({ user, params, query }) => {
    const { row, attachments, sanitized, document, allowImages, sender } = await render(
      user.id,
      params["messageId"],
      query.get("images"),
    )
    const recipients = recipientsOf(row)
    return json({
      message: {
        ...summaryOf(row),
        bcc: recipients.bcc,
        replyTo: recipients.replyTo,
        attachments: attachments.map((entry) => ({
          id: entry.id,
          filename: entry.filename,
          mimeType: entry.mime_type,
          size: Number(entry.size),
          inline: entry.inline,
        })),
        bodyAvailable: row.body_fetched,
        text: row.body_text ?? "",
        document,
        remoteImages: sanitized?.remoteImages ?? 0,
        blockedImages: sanitized?.blockedImages ?? 0,
        imagesAllowed: allowImages,
        sender,
      },
    })
  })

  // The same document as a page, for `<iframe sandbox src>`: its policy also arrives as a header,
  // so it does not inherit the app's policy the way a `srcdoc` document would.
  route("GET", "/messages/:messageId/document", async ({ request, user, params, query }) => {
    const { document } = await render(user.id, params["messageId"], query.get("images"))
    if (document === null) throw new HttpError(409, "no_body", "The message body is not available")
    return new Response(document, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        // Only the app itself may frame the message; this policy replaces the app's own.
        "content-security-policy": `${documentPolicy(ctx.imageOrigin)}; frame-ancestors 'self'; ${sandboxFor(request)}`,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cache-control": "private, no-store",
        vary: "sec-fetch-dest, sec-fetch-site",
      },
    })
  })

  route("GET", "/messages/:messageId/attachments/:attachmentId", async ({ user, params }) => {
    const message = await ownedMessage(host.db, user.id, params["messageId"])
    const attachmentId = params["attachmentId"]
    if (!isUuid(attachmentId)) throw notFound()
    const [attachment] = await host.db.query<AttachmentRow>(
      `select * from attachments where id = $1 and message_id = $2`,
      [attachmentId, message.id],
    )
    if (attachment === undefined) throw notFound()
    const stream = await streamPart(ctx, message, attachment.part, ctx.limits.messageBytes)
    if (stream === null)
      throw new HttpError(409, "not_on_server", "The message is no longer on the server")
    return new Response(stream, {
      headers: {
        "content-type": /^[\w.+-]+\/[\w.+-]+$/.test(attachment.mime_type)
          ? attachment.mime_type
          : "application/octet-stream",
        "content-disposition": attachmentDisposition("attachment", attachment.filename),
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "private, no-store",
      },
    })
  })

  route("POST", "/messages/actions", async ({ request, user }) => {
    const body = await readJson(request, actionBody)
    if (body.messageIds.length === 0) return json({ applied: 0, markedOnly: 0 })
    const result = await applyLocally(host.db, user.id, body.messageIds, body.action, body.folderId)
    for (const accountId of result.accountIds) {
      const account = await accountById(host.db, accountId)
      if (account === null) continue
      await ctx.publish.folders(user.id, accountId, result.folderIds)
      void ctx.sessions
        .of(account)
        .requestFlush()
        .catch((error: unknown) =>
          host.log.warn("Mail actions wait for the server", { accountId, error: String(error) }),
        )
    }
    return json({ applied: body.messageIds.length, markedOnly: result.markedOnly })
  })

  route("GET", "/search", async ({ user, query }) => {
    const text = (query.get("q") ?? "").slice(0, 200)
    const accountId = query.get("accountId")
    if (accountId !== null) await ownedAccount(host.db, user.id, accountId)
    const limit = limitParam(query, 30, 100)
    const rows = await searchMessages(host.db, {
      userId: user.id,
      text,
      accountId,
      cursor: cursorParam(query),
      limit,
    })
    const last = rows.at(-1)
    return json({
      messages: rows.map(summaryOf),
      nextCursor:
        rows.length === limit && last !== undefined
          ? encodeCursor({ at: new Date(last.received_at), id: last.id })
          : null,
    })
  })
}
