/**
 * Component jobs across real crashes: `audit serve` runs in a child process that is killed with
 * SIGKILL while a job runs. The job goes on within seconds of the restart (not after pg-boss's
 * 15-minute expiry), and never beside the run of an instance that is still alive.
 *
 * The test component records each attempt and, after it, the finished job. `WORKER_HOLD=during`
 * makes its handler wait forever after recording the attempt, so the process can be killed then.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD, setupWorkspace } from "@audit/testkit/fixtures"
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

const WORKER = `export default { activate: async (host) => {
  host.jobs.handle("work", async (data) => {
    await host.db.query("insert into attempts (n, pid) values ($1, $2)", [data.n, process.pid])
    if (process.env.WORKER_HOLD === "during") await new Promise(() => {})
    await host.db.query("insert into done (n, pid) values ($1, $2)", [data.n, process.pid])
  })
  host.http.route("POST", "/work", async ({ request }) => {
    await host.jobs.enqueue("work", await request.json())
    return new Response(null, { status: 202 })
  })
} }`

const start = async (hold?: "during", dataDir = db.config.dataDir) => {
  const server = await spawnServer(
    { ...db.config, dataDir },
    hold === undefined ? {} : { WORKER_HOLD: hold },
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
  readonly n: number
  readonly pid: number
}

const rows = (table: "attempts" | "done", n: number) =>
  db.superuser.unsafe<Row[]>(
    `select n, pid from component_worker.${table} where n = $1 order by seq`,
    [n],
  )

/** Waits until `table` holds `count` rows for job `n`. */
const until = (table: "attempts" | "done", n: number, count = 1, ms = 30_000) =>
  eventually(async () => {
    const found = await rows(table, n)
    return found.length >= count ? found : undefined
  }, ms)

beforeAll(async () => {
  db = await makeTestDatabase()
  email = (await setupWorkspace(db)).email
  await mkdir(db.config.componentsDir, { recursive: true })
}, 60_000)

afterAll(async () => {
  await Promise.all([...servers].map((server) => server.crash()))
  await db?.drop()
})

test("a job cut off by a crash goes on within seconds, never beside a live run", async () => {
  const file = await buildCustom(
    db.config.componentsDir,
    "worker",
    WORKER,
    { migrations: "migrations", contributes: { jobs: [{ name: "work" }] } },
    {
      "migrations/0001_init.sql": `
        create table attempts (seq serial primary key, n int, pid int);
        create table done (seq serial primary key, n int, pid int);`,
    },
  )

  // 1. Killed while the job runs; the restarted server runs it again.
  const first = await start("during")
  expect(
    (
      await first.api.post("/api/admin/components/install", first.cookie, {
        file,
        password: PASSWORD,
      })
    ).status,
  ).toBe(200)
  expect((await first.api.post("/api/components/worker/work", first.cookie, { n: 1 })).status).toBe(
    202,
  )
  await until("attempts", 1)
  await first.crash()
  const second = await start()
  const restarted = Date.now()
  const done = await until("done", 1)
  // Its claim went stale 10 s after its last renewal; then it was due at once.
  expect(Date.now() - restarted).toBeLessThan(20_000)
  expect(done.map((row) => row.pid)).toEqual([second.server.process.pid])
  expect((await rows("attempts", 1)).map((row) => row.pid)).toEqual([
    first.server.process.pid,
    second.server.process.pid,
  ])
  await second.crash()

  // 2. A run a live instance holds is never started by another; once it dies, the other does.
  const holder = await start("during")
  expect(
    (await holder.api.post("/api/components/worker/work", holder.cookie, { n: 2 })).status,
  ).toBe(202)
  await until("attempts", 2)
  const other = await start(undefined, join(db.config.dataDir, "other-instance"))
  // Real time on purpose: the claim lives in the database across processes. Past the 10 s
  // heartbeat twice over it is still renewed, so the other instance never takes the job.
  await Bun.sleep(22_000)
  expect((await rows("attempts", 2)).map((row) => row.pid)).toEqual([holder.server.process.pid])
  expect(await rows("done", 2)).toHaveLength(0)
  await holder.crash()
  const crashed = Date.now()
  const takenOver = await until("done", 2)
  expect(Date.now() - crashed).toBeLessThan(20_000)
  expect(takenOver.map((row) => row.pid)).toEqual([other.server.process.pid])
  await other.crash()
}, 180_000)
