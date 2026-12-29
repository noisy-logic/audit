/**
 * A component outlives the process and its disk: after a restart with an empty DATA_DIR (a new
 * container) it is unpacked again from the package stored in Postgres, checked against its hash,
 * and runs. With `COMPONENTS=false` nothing loads, and the owner's list still works.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { addBundledComponents } from "@audit/testkit/bundled-components"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir, readdir, rm, stat, utimes } from "node:fs/promises"
import { join, relative } from "node:path"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildProbe, client, freePort, signIn } from "./component-helpers.ts"

let db: TestDatabase
let running: RunningServer | undefined
let email: string
/** The probe's cache folder, named by its package's SHA-256. */
let probeSha: string

const start = async (components = true) => {
  const port = freePort()
  const origin = `http://localhost:${port}`
  running = await startServer(
    { ...db.config, port, url: new URL(origin), components },
    { gracefulStopMs: 500 },
  )
  await running.componentsStarted
  return { origin, api: client(origin), cookie: await signIn(origin, email) }
}

const stop = async () => {
  await running?.stop()
  running = undefined
}

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const probe = await buildProbe(db.config.componentsDir)
  probeSha = new Bun.CryptoHasher("sha256")
    .update(await Bun.file(join(db.config.componentsDir, probe)).bytes())
    .digest("hex")
  email = (await setupWorkspace(db)).email
}, 60_000)

afterAll(async () => {
  await stop()
  await db?.drop()
})

test("an installed component runs again after a restart with an empty data folder", async () => {
  const first = await start()
  const installed = await first.api.install("probe-1.0.0.zip", first.cookie)
  expect(installed.status).toBe(200)
  await first.api.post("/api/components/probe/notes", first.cookie, { text: "kept in postgres" })
  await stop()

  const cache = join(db.config.dataDir, "components")
  // The probe's folder beside the bundled graph's, which is on where a workspace exists.
  const unpacked = await readdir(cache)
  expect(unpacked).toContain(probeSha)
  await rm(db.config.dataDir, { recursive: true, force: true })
  // The tests keep the bundled folder in the data folder; an image keeps it apart.
  await addBundledComponents(db.config.componentsDir)
  // A folder no enabled component uses, such as an older version's: removed at start.
  await mkdir(join(cache, "0000-stale"), { recursive: true })

  const second = await start()
  const notes = await second.api.get("/api/components/probe/notes", second.cookie)
  expect(notes.status).toBe(200)
  expect(await notes.json()).toEqual([{ id: 1, body: "kept in postgres" }])
  expect((await readdir(cache)).sort()).toEqual(unpacked.sort())
  expect((await second.api.get(`/components/probe/${probeSha}/web.js`, second.cookie)).status).toBe(
    200,
  )
  await stop()
}, 60_000)

test("files changed in the cache are replaced from the stored package at the next start", async () => {
  const cache = join(db.config.dataDir, "components")
  const first = await start()
  const original = await (
    await first.api.get(`/components/probe/${probeSha}/web.js`, first.cookie)
  ).text()
  await stop()
  await Bun.write(join(cache, probeSha, "web.js"), "tampered")
  await Bun.write(join(cache, probeSha, "server.js"), "throw new Error('tampered')")

  const second = await start()
  expect(
    await (await second.api.get(`/components/probe/${probeSha}/web.js`, second.cookie)).text(),
  ).toBe(original)
  expect((await second.api.get("/api/components/probe/notes", second.cookie)).status).toBe(200)
  await stop()
}, 60_000)

test("a server that starts beside another on the same data folder takes nothing from under it", async () => {
  const cache = join(db.config.dataDir, "components")
  const first = await start()
  const before = await stat(join(cache, probeSha))
  // What a third one is unpacking right now, and what a crash left long ago.
  const fresh = join(cache, "0000.now.tmp")
  const old = join(cache, "0000.old.tmp")
  await mkdir(fresh)
  await mkdir(old)
  await utimes(old, new Date(0), new Date(0))

  const beside = running
  const second = await start()
  expect((await second.api.get("/api/components/probe/notes", second.cookie)).status).toBe(200)
  expect((await first.api.get("/api/components/probe/notes", first.cookie)).status).toBe(200)
  // The same folder, not another in its place: the first one's imports still find their files.
  expect((await stat(join(cache, probeSha))).ino).toBe(before.ino)
  const left = await readdir(cache)
  expect(left).toContain("0000.now.tmp")
  expect(left).not.toContain("0000.old.tmp")
  await stop()
  await beside?.stop()
  await rm(fresh, { recursive: true })
}, 60_000)

test("safe mode loads nothing, and the list still works", async () => {
  const safe = await start(false)
  expect((await safe.api.get("/api/components/probe/notes", safe.cookie)).status).toBe(404)
  expect(await (await safe.api.get("/api/components", safe.cookie)).json()).toEqual([])
  const list = (await (await safe.api.get("/api/admin/components", safe.cookie)).json()) as {
    safeMode: boolean
    installed: ReadonlyArray<{ id: string; status: string; active: boolean }>
  }
  expect(list.safeMode).toBe(true)
  // Beside the bundled calendar, adopted at start and disabled on a workspace that never used it.
  expect(list.installed.filter((component) => component.id === "probe")).toEqual([
    expect.objectContaining({ id: "probe", status: "enabled", active: false }),
  ])
  const enable = await safe.api.confirmed("/api/admin/components/probe/enable", safe.cookie)
  expect(enable.status).toBe(422)
  expect(((await enable.json()) as { message: string }).message).toContain("COMPONENTS=false")
  await stop()
}, 60_000)

test("a relative DATA_DIR (the default is ./data) unpacks and runs components too", async () => {
  const port = freePort()
  const origin = `http://localhost:${port}`
  running = await startServer(
    {
      ...db.config,
      dataDir: relative(process.cwd(), db.config.dataDir),
      port,
      url: new URL(origin),
    },
    { gracefulStopMs: 500 },
  )
  await running.componentsStarted
  const cookie = await signIn(origin, email)
  const notes = await client(origin).get("/api/components/probe/notes", cookie)
  expect(notes.status).toBe(200)
  await stop()
}, 60_000)
