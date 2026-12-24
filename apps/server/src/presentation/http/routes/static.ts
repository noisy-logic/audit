import { join, normalize } from "node:path"
import type { Hono } from "hono"
import type { AppEnv } from "../env.ts"
import { resolveStaticPath } from "./static-path.ts"

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "content-type": "text/plain;charset=utf-8" } })

/**
 * The built SPA: an existing file is served as it is (hashed `/assets/*` cached for a year), any
 * other path gets `index.html` so the client router can handle it. A missing `/assets/*` file is a
 * 404: a tab still running an older build asks for its chunks by name, and `index.html` under a
 * script's name would be cached as that script.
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
      const file = Bun.file(resolved.path)
      if (await file.exists()) {
        return new Response(file, {
          headers: asset ? { "cache-control": "public, max-age=31536000, immutable" } : {},
        })
      }
    }
    if (asset) {
      return new Response("Not found", {
        status: 404,
        headers: { "content-type": "text/plain;charset=utf-8", "cache-control": "no-store" },
      })
    }
    const index = Bun.file(join(webRoot, "index.html"))
    if (await index.exists()) {
      return new Response(index, { headers: { "cache-control": "no-cache" } })
    }
    return text("The web app is not built. Run `bun run build:web`.", 404)
  })
}
