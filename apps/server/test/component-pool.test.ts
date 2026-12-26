/**
 * Components share a few of the server's database connections: a component that opens as many
 * transactions as it can and waits inside them never leaves the app without connections.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
export default {
  register: (host) => {
    host.http.route("POST", "/hold", async () => {
      // Waits inside each transaction, as a network call there would.
      for (let at = 0; at < 20; at++) {
        void host.transaction(async (tx) => {
          await tx.query("select 1")
          await new Promise((resolve) => setTimeout(resolve, 8000))
        }).catch(() => {})
        void host.db.transaction(async (tx) => {
          await tx.query("select 1")
          await new Promise((resolve) => setTimeout(resolve, 8000))
        }).catch(() => {})
      }
      return new Response(null, { status: 204 })
    })
  },
}
`

let db: TestDatabase
let running: RunningServer

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const file = await buildCustom(db.config.componentsDir, "hog", SERVER, {})
  const port = freePort()
  const origin = `http://localhost:${port}`
  running = await startServer(
    { ...db.config, port, url: new URL(origin) },
    { gracefulStopMs: 500, componentLimits: { transactionMs: 9_000 } },
  )
  const owner = await setupWorkspace(db)
  const cookie = await signIn(origin, owner.email)
  const api = client(origin)
  expect(
    (await api.post("/api/admin/components/install", cookie, { file, password: PASSWORD })).status,
  ).toBe(200)
  Object.assign(globalThis, { api, cookie })
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
}, 30_000)

test("a component holding every transaction it can leaves the app answering", async () => {
  const { api, cookie } = globalThis as unknown as {
    api: ReturnType<typeof client>
    cookie: string
  }
  expect((await api.post("/api/components/hog/hold", cookie)).status).toBe(204)
  const started = Date.now()
  for (let at = 0; at < 5; at++) {
    expect((await api.get("/api/projects", cookie)).status).toBe(200)
  }
  expect(Date.now() - started).toBeLessThan(3_000)
}, 60_000)
