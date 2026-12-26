import { join, normalize } from "node:path"
import type { Hono } from "hono"
import type { AppEnv } from "../env.ts"
import {
  acceptedEncodings,
  ENCODING_EXTENSION,
  type Encoding,
  isCompressibleType,
} from "../middleware/compression.ts"
import { resolveStaticPath } from "./static-path.ts"

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "content-type": "text/plain;charset=utf-8" } })

const IMMUTABLE = "public, max-age=31536000, immutable"
/** The page and the service worker: asked for again on every load (a 304 when unchanged). */
const CHECKED = "no-cache"
/**
 * Files that keep their name across builds (`theme-init.js`, the icons, the manifest,
 * `robots.txt`): used for an hour without asking, then used while the browser checks for a new
 * one, so the theme script that blocks the page's first paint rarely waits on the network.
 */
const NAMED = "public, max-age=3600, stale-while-revalidate=604800"

/** Whether `If-None-Match` names `etag` (weak comparison, as for a GET). */
const matchesEtag = (ifNoneMatch: string, etag: string) =>
  ifNoneMatch.trim() === "*" ||
  ifNoneMatch.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)

/**
 * One built file, in the best encoding the client accepts that the build left next to it
 * (`<file>.br`, `<file>.gz`; see `apps/web/compress.ts`), or as it is. A range request always gets
 * the plain file, which Bun slices. Without the variants (a build that skipped them) everything is
 * served plain. `undefined` when the file does not exist.
 */
const serveFile = async (
  request: Request,
  path: string,
  cacheControl: string | undefined,
): Promise<Response | undefined> => {
  const plain = Bun.file(path)
  if (!(await plain.exists())) return undefined
  const headers = new Headers({ "content-type": plain.type })
  if (cacheControl !== undefined) headers.set("cache-control", cacheControl)
  let body = plain
  let encoding: Encoding | undefined
  if (isCompressibleType(plain.type)) {
    headers.set("vary", "Accept-Encoding")
    if (!request.headers.has("range")) {
      for (const accepted of acceptedEncodings(request.headers.get("accept-encoding"))) {
        const variant = Bun.file(path + ENCODING_EXTENSION[accepted])
        if (await variant.exists()) {
          body = variant
          encoding = accepted
          break
        }
      }
    }
  }
  // Size and modification time, as most servers do; each encoding is its own representation.
  const etag = `"${body.lastModified.toString(36)}-${body.size.toString(36)}${encoding === undefined ? "" : `-${encoding}`}"`
  headers.set("etag", etag)
  headers.set("last-modified", new Date(plain.lastModified).toUTCString())
  if (encoding !== undefined) headers.set("content-encoding", encoding)
  const ifNoneMatch = request.headers.get("if-none-match")
  if (ifNoneMatch !== null && matchesEtag(ifNoneMatch, etag)) {
    headers.delete("content-type")
    return new Response(null, { status: 304, headers })
  }
  // Hono answers HEAD with the GET response without its body; the length stays the file's.
  if (request.method === "HEAD") headers.set("content-length", String(body.size))
  return new Response(body, { headers })
}

/**
 * The built SPA: an existing file is served as it is (hashed `/assets/*` cached for a year, the
 * page and the service worker checked on every load, other named files for an hour), any
 * other path gets `index.html` so the client router can handle it. A missing `/assets/*` file is a
 * 404: a tab still running an older build asks for its chunks by name, and `index.html` under a
 * script's name would be cached as that script. Every file carries an ETag, so the page and the
 * service worker revalidate with a 304.
 */
export const staticRoutes = (app: Hono<AppEnv>, webDist: string): void => {
  const webRoot = normalize(webDist)
  app.get("*", async (c) => {
    // The raw pathname: Hono's own path is partly decoded, and the resolver decodes it once.
    const { pathname } = new URL(c.req.url)
    const resolved = resolveStaticPath(webRoot, pathname)
    if (resolved.kind === "malformed") return text("Bad request", 400)
    const asset = pathname.startsWith("/assets/")
    if (resolved.kind === "file" && pathname !== "/") {
      const cache = asset ? IMMUTABLE : pathname === "/sw.js" ? CHECKED : NAMED
      const file = await serveFile(c.req.raw, resolved.path, cache)
      if (file !== undefined) return file
    }
    if (asset) {
      return new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain;charset=utf-8", "cache-control": "no-store" },
      })
    }
    return (
      (await serveFile(c.req.raw, join(webRoot, "index.html"), CHECKED)) ??
      text("The web app is not built. Run `bun run build:web`.", 404)
    )
  })
}
