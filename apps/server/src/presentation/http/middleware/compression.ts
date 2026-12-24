/**
 * Response compression. Built files are compressed once by the web build (`apps/web/compress.ts`)
 * and only picked here (`routes/static.ts`); component files once on first request; API responses
 * on the fly at a cheap level, by the middleware below.
 *
 * Compression next to secrets (BREACH): an attacker who can make the victim's browser send many
 * requests with a guess in them, and can see the encrypted lengths, can recover a secret in the
 * same compressed body. That attack needs requests the attacker starts, carrying the victim's
 * cookie. Here an API response is compressed only for a request the app itself made
 * (`Sec-Fetch-Site: same-origin`, or `none` for an address the person typed) or, without Fetch
 * Metadata, one without a cookie (a token client, which the attacker cannot drive). A cross-site
 * request (a link, a form or a navigation from another page) gets the response uncompressed, so
 * there is nothing to measure. Better Auth's routes (`/api/auth/*`, session tokens) are never
 * compressed, nor responses with their own Content-Security-Policy (sandboxed documents and
 * files) or Content-Disposition (downloads), whose headers stay exactly as their route set them.
 */
import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"
import type { MiddlewareHandler } from "hono"
import type { AppEnv } from "../env.ts"

export type Encoding = "br" | "gzip"

/** Below this, the saving is smaller than the cost; built files use the same floor. */
export const MIN_COMPRESSED_BYTES = 1024

/** The file extension of each encoding's precompressed variant. */
export const ENCODING_EXTENSION: Readonly<Record<Encoding, string>> = { br: ".br", gzip: ".gz" }

/**
 * The encodings the client accepts, best first: brotli before gzip at equal weight, `q=0` refused,
 * `*` standing for any not named. Empty when only `identity` is left.
 */
export const acceptedEncodings = (header: string | null | undefined): ReadonlyArray<Encoding> => {
  if (header === null || header === undefined || header === "") return []
  const weights = new Map<string, number>()
  for (const part of header.split(",")) {
    const [name = "", ...params] = part.split(";")
    let weight = 1
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
      if (match !== null) weight = Number(match[1])
    }
    weights.set(name.trim().toLowerCase(), Number.isFinite(weight) ? weight : 0)
  }
  const any = weights.get("*") ?? 0
  return (["br", "gzip"] as const)
    .map((encoding) => ({ encoding, weight: weights.get(encoding) ?? any }))
    .filter(({ weight }) => weight > 0)
    .toSorted((a, b) => b.weight - a.weight)
    .map(({ encoding }) => encoding)
}

const COMPRESSIBLE_APPLICATION: Record<string, true> = {
  "application/json": true,
  "application/javascript": true,
  "application/xml": true,
  "application/wasm": true,
  "application/manifest+json": true,
}

/** Text formats worth compressing; an event stream must reach the browser as it is written. */
export const isCompressibleType = (contentType: string | null | undefined): boolean => {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? ""
  if (type === "text/event-stream") return false
  return (
    type.startsWith("text/") ||
    COMPRESSIBLE_APPLICATION[type] === true ||
    type.endsWith("+json") ||
    type.endsWith("+xml")
  )
}

/** Adds `value` to the response's `Vary` unless it is already there. */
export const appendVary = (headers: Headers, value: string): void => {
  const current = headers.get("vary")
  if (current === null || current.trim() === "") {
    headers.set("vary", value)
    return
  }
  const names = current.split(",").map((name) => name.trim().toLowerCase())
  if (names.includes("*") || names.includes(value.toLowerCase())) return
  headers.set("vary", `${current}, ${value}`)
}

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

/** Compresses off the main thread; `cheap` for per-response work, otherwise for kept results. */
export const compress = (
  bytes: Uint8Array,
  encoding: Encoding,
  effort: "cheap" | "thorough",
): Promise<Uint8Array> =>
  encoding === "br"
    ? brotli(bytes, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: effort === "cheap" ? 4 : 9,
          [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
          [constants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength,
        },
      })
    : gzipAsync(bytes, { level: effort === "cheap" ? 5 : 9 })

/** Whether the request comes from the app's own pages (or a cookieless client): see the top. */
export const madeByTheApp = (headers: Headers): boolean => {
  const site = headers.get("sec-fetch-site")
  if (site !== null) return site === "same-origin" || site === "none"
  return !headers.has("cookie")
}

/**
 * Compresses API responses of text formats over `MIN_COMPRESSED_BYTES` (brotli quality 4 or gzip
 * level 5). A response that is already encoded, a download, a document with its own policy, an
 * event stream and `no-transform` are passed as they are; so is anything a proxy in front asks for
 * without `Accept-Encoding`.
 */
export const compression: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next()
  // Better Auth's routes never.
  const path = c.req.path
  if (!path.startsWith("/api/") || path.startsWith("/api/auth/") || c.req.method === "HEAD") return
  const response = c.res
  const headers = response.headers
  const { status } = response
  if (
    response.body === null ||
    status < 200 ||
    status >= 300 ||
    status === 204 ||
    status === 206 ||
    headers.has("content-encoding") ||
    headers.has("content-range") ||
    headers.has("content-security-policy") ||
    headers.has("content-disposition") ||
    !isCompressibleType(headers.get("content-type")) ||
    /\bno-transform\b/i.test(headers.get("cache-control") ?? "")
  ) {
    return
  }
  const declared = headers.get("content-length")
  if (declared !== null && Number(declared) < MIN_COMPRESSED_BYTES) return
  appendVary(headers, "Accept-Encoding")
  const [encoding] = acceptedEncodings(c.req.header("accept-encoding"))
  if (encoding === undefined || !madeByTheApp(c.req.raw.headers)) return
  const bytes = await response.bytes()
  const init = { status: response.status, statusText: response.statusText, headers }
  if (bytes.byteLength < MIN_COMPRESSED_BYTES) {
    c.res = new Response(bytes, init)
    return
  }
  const encoded = await compress(bytes, encoding, "cheap")
  headers.set("content-encoding", encoding)
  headers.delete("content-length")
  const etag = headers.get("etag")
  if (etag !== null && !etag.startsWith("W/")) headers.set("etag", `W/${etag}`)
  c.res = new Response(encoded, init)
}
