/**
 * Ids a component may not take unless it is bundled with the server: a built-in feature's or an
 * official component's (here `calendar`, `assistant` and `graph`, which their bundled packages
 * adopted at start), and the id of a package in the bundled folder.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir, mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, freePort, proofHeader, signIn } from "./component-helpers.ts"

const SERVER = `export default { activate: async () => {} }\n`

let db: TestDatabase
let running: RunningServer
let origin: string
let owner: Person
let cookie: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  await buildCustom(db.config.componentsDir, "gatekeeper", SERVER)
  const port = freePort()
  origin = `http://localhost:${port}`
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
  // The bundled calendar, assistant and graph only, adopted at start.
  const rows = await db.superuser`select id from public.components order by id`
  expect(rows).toEqual([{ id: "assistant" }, { id: "calendar" }, { id: "graph" }])
})
