/**
 * An error in a component's own timers, outside any call the host makes, is logged and the server
 * keeps running. It runs `audit serve` in its own process: the test runner treats any unhandled
 * error in its own process as a failure, whatever listeners the server registered.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD, setupWorkspace } from "@audit/testkit/fixtures"
import { Redacted } from "effect"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

let db: TestDatabase
let server: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined

beforeAll(async () => {
  db = await makeTestDatabase()
}, 60_000)

afterAll(async () => {
  server?.kill()
  await server?.exited
  await db?.drop()
})

test("an unhandled rejection in a component's background work does not end the server", async () => {
  const email = (await setupWorkspace(db)).email
  await mkdir(db.config.componentsDir, { recursive: true })
  const file = await buildCustom(
    db.config.componentsDir,
    "loose-ends",
    `export default { activate: async (host) => {
      host.http.route("POST", "/fail-later", async () => {
        setTimeout(() => { Promise.reject(new Error("rejected in the background")) }, 10)
        setTimeout(() => { throw new Error("thrown in the background") }, 20)
        return new Response(null, { status: 202 })
      })
      host.http.route("GET", "/alive", async () => new Response("yes"))
    } }`,
  )
  const port = freePort()
  const origin = `http://localhost:${port}`
  server = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), "serve"], {
    env: {
      ...process.env,
      AUDIT_URL: origin,
      PORT: String(port),
      DATABASE_URL: Redacted.value(db.config.databaseUrl),
      AUDIT_SECRET_KEY: Redacted.value(db.config.secretKey),
      DATA_DIR: db.config.dataDir,
      COMPONENTS_DIR: db.config.componentsDir,
      WEB_DIST: db.config.webDist,
      LOG_LEVEL: "error",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const deadline = Date.now() + 30_000
  while (
    (await fetch(`${origin}/readyz`).then(
      (r) => r.status,
      () => 0,
    )) !== 200
  ) {
    if (Date.now() > deadline || server.exitCode !== null) throw new Error("serve did not start")
    await Bun.sleep(100)
  }
  const api = client(origin)
  const cookie = await signIn(origin, email)
  expect(
    (await api.post("/api/admin/components/install", cookie, { file, password: PASSWORD })).status,
  ).toBe(200)
  expect((await api.post("/api/components/loose-ends/fail-later", cookie)).status).toBe(202)
  // The errors fire 10 and 20 ms later; give the process time to have ended, were it to.
  await Bun.sleep(500)
  expect(server.exitCode).toBeNull()
  expect(await (await api.get("/api/components/loose-ends/alive", cookie)).text()).toBe("yes")
  server.kill()
  const output = await new Response(server.stdout).text()
  expect(output).toContain("rejected in the background")
}, 60_000)
