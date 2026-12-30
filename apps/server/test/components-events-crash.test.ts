/**
 * Durable events across real crashes: `audit serve` runs in a child process that is killed with
 * SIGKILL between the commit and the delivery, during the delivery, and after the handler but
 * before the acknowledgement. No event is lost, a repeat carries the event's id, events about one
 * item arrive in the order they committed, and the delivery a crash cut off goes on within
 * seconds of the restart, never beside one a live instance still runs.
 *
 * The test component records each attempt and, after it, the handled event. `LEDGER_HOLD` makes
 * its handler wait forever during (`during`) or after (`after`) its work, so the process can be
 * killed at that point.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import {
  buildCustom,
  client,
  eventually,
  type ServerProcess,
  signIn,
  spawnServer,
} from "./component-helpers.ts"

let db: TestDatabase
let email: string
const servers = new Set<ServerProcess>()

const LEDGER = `export default { activate: async (host) => {
  host.events.on("ProjectChanged", async (event) => {
    await host.db.query(
      "insert into attempts (event_id, project_id, kind, pid) values ($1, $2, $3, $4)",
      [event.id, event.entityId, event.data.kind, process.pid],
    )
    if (process.env.LEDGER_HOLD === "during") await new Promise(() => {})
    await host.db.query(
      "insert into handled (event_id, project_id, kind, version) values ($1, $2, $3, $4)",
      [event.id, event.entityId, event.data.kind, event.data.version],
    )
    if (process.env.LEDGER_HOLD === "after") await new Promise(() => {})
  }, { durable: true })
} }`

const start = async (hold?: "during" | "after", dataDir = db.config.dataDir) => {
  const server = await spawnServer(
    { ...db.config, dataDir },
    hold === undefined ? {} : { LEDGER_HOLD: hold },
  )
  servers.add(server)
  return {
    server,
    api: client(server.origin),
    cookie: await signIn(server.origin, email),
    crash: async () => {
      await server.crash()
      servers.delete(server)
    },
  }
}

interface Row {
  readonly seq: number
  readonly event_id: string
  readonly project_id: string
  readonly kind: string
  readonly pid: number | null
}

const attempts = () =>
  db.superuser<
    Row[]
  >`select seq, event_id, project_id, kind, pid from component_ledger.attempts order by seq`
const handled = () =>
  db.superuser<
    Row[]
  >`select seq, event_id, project_id, kind, null::int as pid from component_ledger.handled order by seq`

/** Waits until `rows` holds `count` rows for `eventId`. */
const until = async (rows: () => Promise<Row[]>, eventId: string, count = 1, ms = 30_000) =>
  eventually(async () => {
    const found = (await rows()).filter((row) => row.event_id === eventId)
    return found.length >= count ? found : undefined
  }, ms)

/**
 * Waits until every delivery was acknowledged. An instance killed before that hands its last event
 * on once more, rightly, and the next step would take it for its own.
 */
const acknowledged = () =>
  eventually(async () => {
    const waiting = await db.superuser`select 1 from component_events where component_id = 'ledger'`
    return waiting.length === 0 ? true : undefined
  }, 30_000)

beforeAll(async () => {
  db = await makeTestDatabase()
  email = (await setupWorkspace(db)).email
  await mkdir(db.config.componentsDir, { recursive: true })
}, 60_000)

afterAll(async () => {
  await Promise.all([...servers].map((server) => server.crash()))
  await db?.drop()
})

test("no durable event is lost or handled twice at once across crashes, and order per item holds", async () => {
  const file = await buildCustom(
    db.config.componentsDir,
    "ledger",
    LEDGER,
    {
      migrations: "migrations",
      contributes: { events: { subscribe: [{ type: "ProjectChanged", durable: true }] } },
    },
    {
      "migrations/0001_init.sql": `
        create table attempts (seq serial primary key, event_id text, project_id text, kind text, pid int);
        create table handled (seq serial primary key, event_id text, project_id text, kind text, version int);`,
    },
  )

  // 1. Killed during a delivery, with two more events committed and not yet delivered.
  const first = await start("during")
  expect((await first.api.install(file, first.cookie)).status).toBe(200)
  const created = await first.api.post("/api/projects", first.cookie, { name: "One" })
  expect(created.status).toBe(200)
  const one = ((await created.json()) as { id: string }).id
  const [cut] = await eventually(async () => {
    const rows = await attempts()
    return rows.length > 0 ? rows : undefined
  })
  expect(cut!.pid).toBe(first.server.process.pid)
  // Committed while the component is busy with the first: not yet handed to it.
  expect(
    (await first.api.patch(`/api/projects/${one}`, first.cookie, { name: "One renamed" })).status,
  ).toBe(200)
  expect((await first.api.post("/api/projects", first.cookie, { name: "Two" })).status).toBe(200)
  await first.crash()
  expect(await handled()).toHaveLength(0)
  expect(await attempts()).toHaveLength(1)

  const second = await start()
  const restarted = Date.now()
  const after = await eventually(async () => {
    const rows = await handled()
    return rows.length >= 3 ? rows : undefined
  }, 30_000)
  // The cut-off delivery waited only for its lease to run out, not for a 15-minute expiry.
  expect(Date.now() - restarted).toBeLessThan(15_000)
  expect(after).toHaveLength(3)
  // The interrupted event again, with its id; then the rename of the same project, in order.
  expect(
    after.filter((row) => row.project_id === one).map((row) => [row.event_id, row.kind]),
  ).toEqual([
    [cut!.event_id, "created"],
    [expect.any(String), "updated"],
  ])
  expect(new Set(after.map((row) => row.event_id)).size).toBe(3)
  expect(after.filter((row) => row.project_id !== one).map((row) => row.kind)).toEqual(["created"])

  // 2. Killed after the handler did its work, before the acknowledgement: handled again, same id.
  await acknowledged()
  await second.crash()
  const third = await start("after")
  expect(
    (await third.api.patch(`/api/projects/${one}`, third.cookie, { name: "One again" })).status,
  ).toBe(200)
  const [done] = await eventually(async () => {
    const rows = await handled()
    return rows.length >= 4 ? rows.slice(3) : undefined
  })
  await third.crash()
  const fourth = await start()
  const again = await until(handled, done!.event_id, 2)
  expect(again.map((row) => [row.event_id, row.kind])).toEqual([
    [done!.event_id, "updated"],
    [done!.event_id, "updated"],
  ])

  // 3. A delivery a live instance holds is never taken by another, however long it runs; once
  // that instance dies, the other takes it over.
  await acknowledged()
  await fourth.crash()
  const holder = await start("during")
  expect(
    (await holder.api.patch(`/api/projects/${one}`, holder.cookie, { name: "One, held" })).status,
  ).toBe(200)
  const held = (
    await eventually(async () => {
      const rows = (await attempts()).filter((row) => row.pid === holder.server.process.pid)
      return rows.length > 0 ? rows : undefined
    })
  )[0]!
  // Started once the holder has the delivery: any instance may take an event first (another one
  // polls every second), so one already running could win it from the holder on a busy machine.
  const other = await start(undefined, join(db.config.dataDir, "other-instance"))
  // Real time on purpose: the lease lives in the database across processes. Past the 10 s lease
  // twice over it is still renewed, so the other instance never starts the delivery.
  await Bun.sleep(22_000)
  expect((await attempts()).filter((row) => row.event_id === held.event_id)).toHaveLength(1)
  expect((await handled()).some((row) => row.event_id === held.event_id)).toBe(false)
  await holder.crash()
  const crashed = Date.now()
  const takenOver = await until(handled, held.event_id)
  expect(Date.now() - crashed).toBeLessThan(15_000)
  expect(takenOver).toHaveLength(1)
  const tries = await until(attempts, held.event_id, 2)
  expect(tries.map((row) => row.pid)).toEqual([holder.server.process.pid, other.server.process.pid])
  await other.crash()
}, 180_000)
