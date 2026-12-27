/**
 * What a component registers is checked against its manifest once `activate` is done; a
 * registration after that must be declared too, or a component could hear `ItemsIndexed` (every
 * item, private ones included) without ever asking for `content.read_all`.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
const attempt = (register) => {
  try {
    register()
    return "registered"
  } catch (error) {
    return String(error.message ?? error)
  }
}
export default {
  activate: async (host) => {
    host.events.on("TagsChanged", async () => {})
    host.http.route("POST", "/late", async () =>
      Response.json({
        undeclared: attempt(() => host.events.on("ItemsIndexed", async () => {}, { durable: true })),
        hook: attempt(() => host.hooks.before("task.create", async (input) => input)),
        declared: attempt(() => host.events.on("TagsChanged", async () => {})),
      }),
    )
  },
}
`

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let cookie: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const bundle = await buildCustom(db.config.componentsDir, "latecomer", SERVER, {
    contributes: { events: { subscribe: [{ type: "TagsChanged" }] } },
  })
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  cookie = await signIn(origin, (await setupWorkspace(db)).email)
  expect((await api.install(bundle, cookie)).status).toBe(200)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("a registration after activate that the manifest does not declare is refused", async () => {
  const answer = (await (
    await api.post("/api/components/latecomer/late", cookie)
  ).json()) as Record<string, string>
  expect(answer.undeclared).toContain("after activate is not declared in its manifest")
  expect(answer.hook).toContain("after activate is not declared in its manifest")
  expect(answer.declared).toBe("registered")
})
