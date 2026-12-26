/**
 * Ids a component may not take unless it is bundled with the server: a built-in feature's (here
 * `calendar`), and the id of a package in the bundled folder. A bundled package with a built-in
 * feature's id that did not adopt the feature's data neither hides nor purges it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as calendar from "@audit/application/calendar/commands"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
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
let bundledCalendar: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  bundledCalendar = await buildCustom(db.config.componentsDir, "calendar", SERVER)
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
  for (const id of ["calendar", "github", "gatekeeper"]) {
    const response = await upload(id)
    expect(response.status).toBe(422)
    expect(await response.text()).toContain(`${id} is reserved for a component bundled`)
  }
  const [row] = await db.superuser`select count(*)::int as n from public.components`
  expect(row).toEqual({ n: 0 })
})

test("a bundled package with the feature's id that did not adopt it neither hides nor purges its data", async () => {
  const calendarId = (
    await runAs(
      db,
      owner.actor,
    )(calendar.createCalendar.execute({ name: "Team", color: "#336699" }))
  ).id
  const installed = await api.confirmed("/api/admin/components/install", cookie, {
    file: bundledCalendar,
  })
  expect(installed.status).toBe(200)
  expect((await api.post("/api/admin/components/calendar/disable", cookie)).status).toBe(200)
  const [hidden] = await db.superuser`select audit_hidden_entity_types() as types`
  expect(hidden?.types).not.toContain("calendar")

  expect((await api.post("/api/admin/components/calendar/uninstall", cookie)).status).toBe(200)
  const purged = await api.post("/api/admin/components/calendar/purge", cookie, {
    confirm: "calendar",
  })
  expect(purged.status).toBe(200)
  expect(await db.superuser`select type from public.entities where id = ${calendarId}`).toEqual([
    { type: "calendar" },
  ])
  expect(
    await db.superuser`select kind from public.notification_kinds where component_id = 'calendar' order by kind`,
  ).toEqual([{ kind: "event_changed" }, { kind: "event_invited" }, { kind: "event_reminder" }])
}, 60_000)
