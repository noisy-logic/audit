import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import type { AppEnv } from "../src/presentation/http/env.ts"
import { staticRoutes } from "../src/presentation/http/routes/static.ts"

const root = mkdtempSync(join(tmpdir(), "audit-static-"))
mkdirSync(join(root, "assets"))
writeFileSync(join(root, "index.html"), "<!doctype html><div id=root></div>")
writeFileSync(join(root, "assets", "app-1234.js"), "export {}")
afterAll(() => rmSync(root, { recursive: true, force: true }))

const app = new Hono<AppEnv>()
staticRoutes(app, root)

describe("the built web app", () => {
  test("serves a built chunk, cached for good", async () => {
    const response = await app.request("/assets/app-1234.js")
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toContain("immutable")
  })

  test("answers a chunk an older build asks for with 404, not the page", async () => {
    const response = await app.request("/assets/route-old.js")
    expect(response.status).toBe(404)
    expect(response.headers.get("content-type")).not.toContain("text/html")
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  test("gives any other path the page, for the client router", async () => {
    const response = await app.request("/docs/some-doc")
    expect(response.status).toBe(200)
    expect(await response.text()).toContain("<div id=root>")
  })
})
