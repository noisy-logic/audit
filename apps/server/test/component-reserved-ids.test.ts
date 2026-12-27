/**
 * Ids a component may not take unless it is bundled with the server: a built-in feature's or an
 * official component's (here `calendar` and `assistant`, which their bundled packages adopted at
 * start), and the id of a package in the bundled folder. A bundled package with a built-in
 * feature's id that did not adopt the feature's data (`graph`, which still runs in core) neither
 * hides nor purges it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir, mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, proofHeader, signIn } from "./component-helpers.ts"

const SERVER = `export default { activate: async () => {} }\n`

let db: TestDatabase
let running: RunningServer
let origin: string
let api: ReturnType<typeof client>
let owner: Person
let cookie: string
let bundledGraph: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  bundledGraph = await buildCustom(db.config.componentsDir, "graph", SERVER)
  await buildCustom(db.config.componentsDir, "gatekeeper", SERVER)
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer(
    { ...db.config, port, url: new URL(origin), componentUploads: true },
    { gracefulStopMs: 500 },
  )
  owner = await setupWorkspace(db)
  cookie = await signIn(origin, owner.email)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

const upload = async (id: string) => {
  const outside = await mkdtemp(join(tmpdir(), "audit-reserved-"))
  const form = new FormData()
  form.set(
    "file",
    new File(
      [await Bun.file(join(outside, await buildCustom(outside, id, SERVER))).bytes()],
      "p.zip",
    ),
  )
  return fetch(`${origin}/api/admin/components/upload`, {
    method: "POST",
    headers: { cookie, origin, ...(await proofHeader(origin, cookie)) },
    body: form,
  })
}

test("an upload may take neither a built-in feature's id nor a bundled package's", async () => {
  for (const id of ["calendar", "assistant", "graph", "github", "gatekeeper"]) {
    const response = await upload(id)
    expect(response.status).toBe(422)
    expect(await response.text()).toContain(`${id} is reserved for a component bundled`)
  }
  // The bundled calendar and assistant only, adopted at start.
  const rows = await db.superuser`select id from public.components order by id`
  expect(rows).toEqual([{ id: "assistant" }, { id: "calendar" }])
})

test("a bundled package with the feature's id that did not adopt it neither hides nor purges its data", async () => {
  // A notification kind registered under the graph's id while it is built in, as the calendar's
  // and the assistant's were before they moved.
  await db.superuser`insert into public.notification_kinds (kind, component_id)
    values ('graph_digest', 'graph')`
  const [notification] = await db.superuser`
    insert into public.notifications (user_id, kind, entity_id, group_key)
    select ${owner.userId}, 'graph_digest', id, 'graph_digest:test' from public.entities
    where id = ${owner.userId} returning id`
  const installed = await api.install(bundledGraph, cookie)
  expect(installed.status).toBe(200)
  expect((await api.post("/api/admin/components/graph/disable", cookie)).status).toBe(200)
  const [hidden] = await db.superuser`select audit_hidden_notification_kinds() as kinds`
  expect(hidden?.kinds).not.toContain("graph_digest")

  expect((await api.post("/api/admin/components/graph/uninstall", cookie)).status).toBe(200)
  const purged = await api.post("/api/admin/components/graph/purge", cookie, {
    confirm: "graph",
  })
  expect(purged.status).toBe(200)
  expect(
    await db.superuser`select kind from public.notifications where id = ${notification?.id}`,
  ).toEqual([{ kind: "graph_digest" }])
  expect(
    await db.superuser`select kind from public.notification_kinds where component_id = 'graph'`,
  ).toEqual([{ kind: "graph_digest" }])
}, 60_000)
