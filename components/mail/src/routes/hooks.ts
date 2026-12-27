/**
 * Image routes for message documents. The document lives in an iframe with an empty sandbox (an
 * opaque origin that sends no session cookie), so these are hooks authorised by a signed,
 * expiring token naming the person and the message; the message must still be theirs.
 */
import type { ComponentRequest } from "@audit/component-sdk/server"
import type { MailContext } from "../context.ts"
import { HttpError } from "../http/respond.ts"
import { fetchImage, ProxyRefused } from "../media/proxy.ts"
import { verifyToken } from "../media/signing.ts"
import { attachmentDisposition, RASTER, streamPart } from "./messages.ts"

const IMAGE_HEADERS = {
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'; sandbox",
  "cross-origin-resource-policy": "cross-origin",
  "referrer-policy": "no-referrer",
  "cache-control": "private, max-age=3600",
}

const missing = () => new Response(null, { status: 404, headers: { "cache-control": "no-store" } })

export const hookRoutes = (ctx: MailContext): void => {
  const { host } = ctx

  /** The message, while it is still the person's and they are still an active member. */
  const owned = async (userId: string, messageId: string) => {
    if ((await host.people.get(userId)) === null) return null
    const [row] = await host.db.query<{
      id: string
      account_id: string
      folder_id: string
      uid: string | number | null
    }>(
      `select m.id, m.account_id, m.folder_id, m.uid from messages m join accounts a on a.id = m.account_id
        where m.id = $1 and a.user_id = $2`,
      [messageId, userId],
    )
    return row ?? null
  }

  const guard =
    (handler: (request: ComponentRequest) => Promise<Response>) =>
    async (request: ComponentRequest) => {
      try {
        return await handler(request)
      } catch (error) {
        if (error instanceof ProxyRefused)
          return new Response(null, { status: 502, headers: { "cache-control": "no-store" } })
        // Busy (503) and the like: the account's connection could not take the request now.
        if (error instanceof HttpError) return new Response(null, { status: error.status })
        host.log.error("Mail image request failed", error)
        return new Response(null, { status: 500 })
      }
    }

  host.http.hook(
    "GET",
    // The token travels in the query, which the host never writes to its logs.
    "/cid",
    guard(async ({ query }) => {
      const token = verifyToken(ctx.signingKey, query.get("t") ?? "", new Date())
      if (token === null || token.kind !== "cid") return missing()
      const message = await owned(token.userId, token.messageId)
      if (message === null) return missing()
      const [attachment] = await host.db.query<{
        part: string
        mime_type: string
        filename: string
      }>(`select part, mime_type, filename from attachments where id = $1 and message_id = $2`, [
        token.attachmentId,
        message.id,
      ])
      if (attachment === undefined || !RASTER.test(attachment.mime_type)) return missing()
      const stream = await streamPart(ctx, message, attachment.part, ctx.limits.imageBytes * 2)
      if (stream === null) return missing()
      return new Response(stream, {
        headers: {
          ...IMAGE_HEADERS,
          "content-type": attachment.mime_type,
          "content-disposition": attachmentDisposition("inline", attachment.filename),
        },
      })
    }),
  )

  host.http.hook(
    "GET",
    "/img",
    guard(async ({ query }) => {
      const token = verifyToken(ctx.signingKey, query.get("t") ?? "", new Date())
      if (token === null || token.kind !== "remote") return missing()
      if ((await owned(token.userId, token.messageId)) === null) return missing()
      const image = await fetchImage(ctx.proxy, token.url)
      return new Response(image.bytes, {
        headers: {
          ...IMAGE_HEADERS,
          "content-type": image.type,
          "content-length": String(image.bytes.byteLength),
        },
      })
    }),
  )
}
