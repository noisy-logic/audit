import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib"
import { Hono } from "hono"
import type { AppEnv } from "../src/presentation/http/env.ts"
import { acceptedEncodings, compression } from "../src/presentation/http/middleware/compression.ts"
import { staticRoutes } from "../src/presentation/http/routes/static.ts"

const SCRIPT = `export const rows = ${JSON.stringify(Array.from({ length: 200 }, (_, i) => `row ${i}`))}\n`
const PAGE = `<!doctype html><title>audit</title>${"<div id=root></div>".repeat(100)}`

const root = mkdtempSync(join(tmpdir(), "audit-compression-"))
mkdirSync(join(root, "assets"))
const write = (path: string, content: string | Uint8Array) =>
  writeFileSync(join(root, path), content)
write("index.html", PAGE)
write("index.html.br", brotliCompressSync(PAGE))
write("index.html.gz", gzipSync(PAGE))
write("assets/app-1234.js", SCRIPT)
write("assets/app-1234.js.br", brotliCompressSync(SCRIPT))
write("assets/app-1234.js.gz", gzipSync(SCRIPT))
// Only a gzip copy: a client that takes both still gets one.
write("assets/style-1234.css", `body{color:red}${" ".repeat(2000)}`)
write("assets/style-1234.css.gz", gzipSync(`body{color:red}${" ".repeat(2000)}`))
// No copies at all: a build that skipped the step.
write("assets/plain-1234.js", SCRIPT)
write("assets/font-1234.woff2", new Uint8Array(4096))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const web = new Hono<AppEnv>()
staticRoutes(web, root)
const get = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  web.request(path, { method, headers })

describe("negotiation", () => {
  test("brotli before gzip, weights and refusals respected", () => {
    expect(acceptedEncodings("gzip, deflate, br, zstd")).toEqual(["br", "gzip"])
    expect(acceptedEncodings("gzip;q=1, br;q=0.5")).toEqual(["gzip", "br"])
    expect(acceptedEncodings("br;q=0, gzip")).toEqual(["gzip"])
    expect(acceptedEncodings("*")).toEqual(["br", "gzip"])
    expect(acceptedEncodings("*;q=0, identity")).toEqual([])
    expect(acceptedEncodings("identity")).toEqual([])
    expect(acceptedEncodings(null)).toEqual([])
  })
})

describe("built files", () => {
  test("the brotli copy, typed as the original, varying by Accept-Encoding", async () => {
    const response = await get("/assets/app-1234.js", { "accept-encoding": "gzip, br" })
    expect(response.headers.get("content-encoding")).toBe("br")
    expect(response.headers.get("content-type")).toContain("text/javascript")
    expect(response.headers.get("vary")).toBe("Accept-Encoding")
    expect(response.headers.get("cache-control")).toContain("immutable")
    expect(brotliDecompressSync(await response.bytes()).toString()).toBe(SCRIPT)
  })

  test("gzip when brotli is not taken or not built", async () => {
    const script = await get("/assets/app-1234.js", { "accept-encoding": "gzip" })
    expect(script.headers.get("content-encoding")).toBe("gzip")
    expect(gunzipSync(await script.bytes()).toString()).toBe(SCRIPT)
    const style = await get("/assets/style-1234.css", { "accept-encoding": "br, gzip" })
    expect(style.headers.get("content-encoding")).toBe("gzip")
    expect(style.headers.get("content-type")).toContain("text/css")
  })

  test("the plain file without Accept-Encoding, without copies, and for binary files", async () => {
    const none = await get("/assets/app-1234.js")
    expect(none.headers.get("content-encoding")).toBeNull()
    expect(await none.text()).toBe(SCRIPT)
    const uncopied = await get("/assets/plain-1234.js", { "accept-encoding": "br, gzip" })
    expect(uncopied.headers.get("content-encoding")).toBeNull()
    expect(await uncopied.text()).toBe(SCRIPT)
    const font = await get("/assets/font-1234.woff2", { "accept-encoding": "br" })
    expect(font.headers.get("content-encoding")).toBeNull()
    expect(font.headers.get("vary")).toBeNull()
  })

  test("the page for client routes, compressed and revalidated with a 304", async () => {
    const first = await get("/docs/some-doc", { "accept-encoding": "br" })
    expect(first.headers.get("content-encoding")).toBe("br")
    expect(first.headers.get("cache-control")).toBe("no-cache")
    const etag = first.headers.get("etag") ?? ""
    expect(etag).toMatch(/^".+-br"$/)
    const again = await get("/", { "accept-encoding": "br", "if-none-match": etag })
    expect(again.status).toBe(304)
    expect(again.headers.get("etag")).toBe(etag)
    expect(again.headers.get("vary")).toBe("Accept-Encoding")
    expect(await again.text()).toBe("")
    // Another encoding is another representation: no 304 for the brotli tag.
    const plain = await get("/", { "if-none-match": etag })
    expect(plain.status).toBe(200)
    expect(plain.headers.get("etag")).not.toBe(etag)
  })

  test("HEAD keeps the type, the encoding and the length of the GET", async () => {
    const head = await get("/assets/app-1234.js", { "accept-encoding": "br" }, "HEAD")
    expect(head.status).toBe(200)
    expect(head.headers.get("content-encoding")).toBe("br")
    expect(head.headers.get("content-type")).toContain("text/javascript")
    expect(head.headers.get("content-length")).toBe(String(brotliCompressSync(SCRIPT).byteLength))
    expect(await head.text()).toBe("")
  })

  test("a range is sliced from the plain file, over a real server", async () => {
    const server = Bun.serve({ port: 0, fetch: (request) => web.fetch(request) })
    try {
      const response = await fetch(`${server.url}assets/app-1234.js`, {
        headers: { "accept-encoding": "br, gzip", range: "bytes=0-9" },
        decompress: false,
      })
      expect(response.status).toBe(206)
      expect(response.headers.get("content-encoding")).toBeNull()
      expect(response.headers.get("content-range")).toBe(`bytes 0-9/${SCRIPT.length}`)
      expect(await response.text()).toBe(SCRIPT.slice(0, 10))
    } finally {
      await server.stop(true)
    }
  })
})

describe("API responses", () => {
  const LARGE = { items: Array.from({ length: 100 }, (_, i) => ({ id: i, title: `Task ${i}` })) }
  const api = new Hono<AppEnv>()
  api.use(compression)
  api.get("/api/tasks", (c) => c.json(LARGE))
  api.get("/api/small", (c) => c.json({ ok: true }))
  api.get("/api/auth/get-session", (c) => c.json(LARGE))
  api.get(
    "/api/events",
    () => new Response(JSON.stringify(LARGE), { headers: { "content-type": "text/event-stream" } }),
  )
  api.get(
    "/api/document",
    () =>
      new Response(JSON.stringify(LARGE), {
        headers: {
          "content-type": "text/html",
          "content-security-policy": "sandbox",
          vary: "sec-fetch-dest",
        },
      }),
  )
  api.get(
    "/api/export",
    () =>
      new Response(JSON.stringify(LARGE), {
        headers: { "content-type": "application/json", "content-disposition": "attachment" },
      }),
  )
  api.get(
    "/api/encoded",
    () =>
      new Response(gzipSync(JSON.stringify(LARGE)), {
        headers: { "content-type": "application/json", "content-encoding": "gzip" },
      }),
  )
  api.get("/hooks/probe/ping", (c) => c.json(LARGE))
  const call = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    api.request(path, {
      method,
      headers: { "accept-encoding": "br, gzip", "sec-fetch-site": "same-origin", ...headers },
    })

  test("large JSON from the app's own pages is compressed, brotli first", async () => {
    const response = await call("/api/tasks")
    expect(response.headers.get("content-encoding")).toBe("br")
    expect(response.headers.get("vary")).toContain("Accept-Encoding")
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(JSON.parse(brotliDecompressSync(await response.bytes()).toString())).toEqual(LARGE)
    const gzip = await call("/api/tasks", { "accept-encoding": "gzip" })
    expect(gzip.headers.get("content-encoding")).toBe("gzip")
    expect(JSON.parse(gunzipSync(await gzip.bytes()).toString())).toEqual(LARGE)
  })

  test("a cross-site request gets it plain, so its size tells nothing (BREACH)", async () => {
    const crossSite = await call("/api/tasks", { "sec-fetch-site": "cross-site" })
    expect(crossSite.headers.get("content-encoding")).toBeNull()
    expect(await crossSite.json()).toEqual(LARGE)
    const sameSite = await call("/api/tasks", { "sec-fetch-site": "same-site" })
    expect(sameSite.headers.get("content-encoding")).toBeNull()
    // Without Fetch Metadata: a cookieless client yes, a cookie-bearing one no.
    const token = await api.request("/api/tasks", { headers: { "accept-encoding": "br" } })
    expect(token.headers.get("content-encoding")).toBe("br")
    const legacy = await api.request("/api/tasks", {
      headers: { "accept-encoding": "br", cookie: "session=1" },
    })
    expect(legacy.headers.get("content-encoding")).toBeNull()
  })

  test("never auth, event streams, documents, downloads, hooks, small or encoded bodies", async () => {
    for (const path of [
      "/api/auth/get-session",
      "/api/events",
      "/api/export",
      "/hooks/probe/ping",
    ]) {
      const response = await call(path)
      expect(response.headers.get("content-encoding")).toBeNull()
      expect(await response.json()).toEqual(LARGE)
    }
    const document = await call("/api/document")
    expect(document.headers.get("content-encoding")).toBeNull()
    expect(document.headers.get("vary")).toBe("sec-fetch-dest")
    const small = await call("/api/small")
    expect(small.headers.get("content-encoding")).toBeNull()
    expect(await small.json()).toEqual({ ok: true })
    const encoded = await call("/api/encoded")
    expect(encoded.headers.get("content-encoding")).toBe("gzip")
    expect(JSON.parse(gunzipSync(await encoded.bytes()).toString())).toEqual(LARGE)
  })

  test("HEAD and a client that does not ask are left alone", async () => {
    const head = await call("/api/tasks", {}, "HEAD")
    expect(head.headers.get("content-encoding")).toBeNull()
    const identity = await call("/api/tasks", { "accept-encoding": "identity" })
    expect(identity.headers.get("content-encoding")).toBeNull()
    expect(identity.headers.get("vary")).toContain("Accept-Encoding")
    expect(await identity.json()).toEqual(LARGE)
  })
})
