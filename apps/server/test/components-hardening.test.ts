/**
 * The component host under pressure: clients that go away mid-change, guessed confirmations,
 * activations that hang, background errors, slow jobs, oversized bodies and long statements. Each
 * test fails without the safeguard it names.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { setupWorkspace } from "@audit/testkit/fixtures"
import { Redacted } from "effect"
import { mkdir } from "node:fs/promises"
import { PgBoss } from "pg-boss"
import { type RunningServer, startServer } from "../src/main.ts"
import {
  buildCustom,
  client,
  eventually,
  freePort,
  proofHeader,
  signIn,
} from "./component-helpers.ts"

let db: TestDatabase
let running: RunningServer | undefined
let origin: string
let listenersBefore = 0
let api: ReturnType<typeof client>
let cookie: string
let email: string
let bundled: string

const LIMITS = {
  activateMs: 1_500,
  routeMs: 5_000,
  statementMs: 1_000,
  jobOverrunMs: 5_000,
  stopMs: 500,
} as const

/** What components in this file report back: they run in this process. */
const probe = globalThis as unknown as Record<string, unknown>

const start = async () => {
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer(
    { ...db.config, port, url: new URL(origin) },
    { gracefulStopMs: 500, componentLimits: LIMITS },
  )
  cookie = await signIn(origin, email)
}

const stop = async () => {
  await running?.stop()
  running = undefined
}

const install = (file: string) => api.install(file, cookie)

const statusOf = async (id: string) => {
  const list = (await (await api.get("/api/admin/components", cookie)).json()) as {
    installed: ReadonlyArray<{
      id: string
      version: string
      status: string
      lastError: string | null
      active: boolean
    }>
  }
  return list.installed.find((component) => component.id === id)
}

const sql = async <A = Record<string, unknown>>(query: string): Promise<Array<A>> => [
  ...(await db.superuser.unsafe<A[]>(query)),
]

const trailCount = async (action: string) =>
  (
    await sql<{ count: number }>(
      `select count(*)::int as count from trail_events where action = '${action}'`,
    )
  )[0]?.count ?? 0

/** Sends a request and abandons it once the server has it, as a closed tab does. */
const abandon = async (path: string, body: unknown) => {
  const controller = new AbortController()
  const proof = await proofHeader(origin, cookie)
  const sent = fetch(`${origin}${path}`, {
    method: "POST",
    headers: { cookie, origin, "content-type": "application/json", ...proof },
    body: JSON.stringify(body),
    signal: controller.signal,
  }).catch(() => undefined)
  // Long enough for the request to reach the server and take the lifecycle lock.
  await Bun.sleep(300)
  controller.abort()
  await sent
}

beforeAll(async () => {
  db = await makeTestDatabase()
  bundled = db.config.componentsDir
  await mkdir(bundled, { recursive: true })
  email = (await setupWorkspace(db)).email
  listenersBefore = process.listenerCount("unhandledRejection")
  await start()
}, 60_000)

afterAll(async () => {
  await stop()
  await db?.drop()
})

describe("process error listeners", () => {
  test("are registered only while some component's code is loaded", async () => {
    const count = () => process.listenerCount("unhandledRejection")
    // The bundled graph, turned on at start where a workspace exists, is loaded until it is off.
    expect(count()).toBe(listenersBefore + 1)
    expect((await api.post("/api/admin/components/graph/disable", cookie)).status).toBe(200)
    expect(count()).toBe(listenersBefore)
    const file = await buildCustom(
      bundled,
      "listened",
      `export default { activate: async () => {} }`,
    )
    expect((await install(file)).status).toBe(200)
    expect(count()).toBe(listenersBefore + 1)
    expect((await api.post("/api/admin/components/listened/disable", cookie)).status).toBe(200)
    expect(count()).toBe(listenersBefore)
  })
})

describe("a client that goes away mid-change", () => {
  test("an enable finishes, so a disable that follows wins", async () => {
    const file = await buildCustom(
      bundled,
      "slow-start",
      `export default { activate: async (host) => {
        await new Promise((resolve) => setTimeout(resolve, 800))
        host.http.route("GET", "/ping", async () => new Response("pong"))
      } }`,
    )
    expect((await install(file)).status).toBe(200)
    await api.post("/api/admin/components/slow-start/disable", cookie)
    await abandon("/api/admin/components/slow-start/enable", {})
    const disabled = await api.post("/api/admin/components/slow-start/disable", cookie)
    expect(disabled.status).toBe(200)
    expect(await statusOf("slow-start")).toMatchObject({ status: "disabled", active: false })
    expect((await api.get("/api/components/slow-start/ping", cookie)).status).toBe(404)
  })

  test("an update whose migration was under way is completed, not left half done", async () => {
    const v1 = await buildCustom(
      bundled,
      "slow-update",
      "export default { activate: async () => {} }",
      {
        migrations: "migrations",
      },
      { "migrations/0001_init.sql": "create table things (id int);\n" },
    )
    expect((await install(v1)).status).toBe(200)
    const v2 = await buildCustom(
      bundled,
      "slow-update",
      "export default { activate: async () => {} }",
      { version: "2.0.0", migrations: "migrations" },
      {
        "migrations/0001_init.sql": "create table things (id int);\n",
        "migrations/0002_slow.sql":
          "select pg_sleep(1);\nalter table things add column name text;\n",
      },
    )
    await abandon("/api/admin/components/install", {
      file: v2,
      ...(await api.consentFor(v2, cookie)),
    })
    const after = await eventually(async () => {
      const row = await statusOf("slow-update")
      return row?.version === "2.0.0" && row.active ? row : undefined
    })
    expect(after).toMatchObject({ status: "enabled" })
    expect(await trailCount("component.updated")).toBe(1)
  })

  test("a purge that was under way is recorded", async () => {
    const file = await buildCustom(
      bundled,
      "slow-purge",
      "export default { activate: async () => {} }",
      {
        migrations: "migrations",
      },
      { "migrations/0001_init.sql": "create table held (id int);\n" },
    )
    expect((await install(file)).status).toBe(200)
    expect((await api.post("/api/admin/components/slow-purge/uninstall", cookie)).status).toBe(200)
    // Another session holds the table, so dropping the schema waits for it.
    const holder = db.superuser.begin(async (tx) => {
      await tx.unsafe("lock table component_slow_purge.held in access exclusive mode")
      await Bun.sleep(1_200)
    })
    await abandon("/api/admin/components/slow-purge/purge", { confirm: "slow-purge" })
    await holder
    await eventually(async () => ((await trailCount("component.purged")) === 1 ? true : undefined))
    expect(
      await sql(
        "select 1 from information_schema.schemata where schema_name = 'component_slow_purge'",
      ),
    ).toEqual([])
  })
})

describe("activation", () => {
  test("one that times out has its host closed, and a late stop function is still called", async () => {
    const file = await buildCustom(
      bundled,
      "late-start",
      `export default { activate: async (host) => {
        await new Promise((resolve) => setTimeout(resolve, 2500))
        try { host.http.route("GET", "/late", async () => new Response("late")) }
        catch (error) { globalThis.lateRouteRefused = String(error.message) }
        return async () => { globalThis.lateStopped = true }
      } }`,
    )
    const response = await install(file)
    expect(response.status).toBe(422)
    expect(await statusOf("late-start")).toMatchObject({ status: "failed", active: false })
    await eventually(async () => (probe.lateStopped === true ? true : undefined))
    expect(String(probe.lateRouteRefused)).toContain("after the component stopped")
    expect((await api.get("/api/components/late-start/late", cookie)).status).toBe(404)
  })

  test("when releasing its parked jobs fails, it is stopped and reported failed", async () => {
    const file = await buildCustom(
      bundled,
      "release-fails",
      `export default { activate: async () => async () => { globalThis.releaseStopped = true } }`,
    )
    expect((await install(file)).status).toBe(200)
    expect((await api.post("/api/admin/components/release-fails/disable", cookie)).status).toBe(200)
    await sql(`
      insert into pgboss.job (name, data, start_after)
      values ('component.job',
        '{"component":"release-fails","job":"x","data":{},"parked":true}', now() + interval '1 hour');
      create function refuse_release() returns trigger language plpgsql as $$
        begin raise exception 'release refused'; end $$;
      create trigger refuse_release before update on pgboss.job for each row
        when (new.data->>'component' = 'release-fails') execute function refuse_release();`)
    try {
      delete probe.releaseStopped
      const response = await api.confirmed("/api/admin/components/release-fails/enable", cookie)
      expect(response.status).toBe(422)
      expect(probe.releaseStopped).toBe(true)
      expect(await statusOf("release-fails")).toMatchObject({ status: "failed", active: false })
    } finally {
      await sql(`
        drop trigger refuse_release on pgboss.job;
        drop function refuse_release();`)
    }
  })

  test("a stop function that never returns does not hold up a disable", async () => {
    const file = await buildCustom(
      bundled,
      "stuck-stop",
      `export default { activate: async () => () => new Promise(() => {}) }`,
    )
    expect((await install(file)).status).toBe(200)
    const started = Date.now()
    expect((await api.post("/api/admin/components/stuck-stop/disable", cookie)).status).toBe(200)
    // The test server's stop limit is 500 ms.
    expect(Date.now() - started).toBeLessThan(3_000)
    expect(await statusOf("stuck-stop")).toMatchObject({ status: "disabled", active: false })
  })
})

describe("jobs", () => {
  const worker = (id: string, ms: number) =>
    buildCustom(
      bundled,
      id,
      `export default { activate: async (host) => {
        host.jobs.handle("work", async () => {
          globalThis["${id}Started"] = Date.now()
          await new Promise((resolve) => setTimeout(resolve, ${ms}))
          globalThis["${id}Done"] = Date.now()
        })
        host.jobs.handle("later", async () => {})
        host.http.route("POST", "/work", async () => { await host.jobs.enqueue("work", {}); return new Response(null, { status: 202 }) })
        host.http.route("POST", "/later", async () => {
          await host.jobs.enqueue("later", {}, { startAfter: new Date(Date.now() + 3_600_000) })
          return new Response(null, { status: 202 })
        })
      } }`,
      { contributes: { jobs: [{ name: "work" }, { name: "later" }] } },
    )

  test("a slow job of one component does not hold up another's", async () => {
    expect((await install(await worker("slow-jobs", 6_000))).status).toBe(200)
    expect((await install(await worker("quick-jobs", 0))).status).toBe(200)
    await api.post("/api/components/slow-jobs/work", cookie)
    await eventually(async () => (probe["slow-jobsStarted"] !== undefined ? true : undefined))
    await api.post("/api/components/quick-jobs/work", cookie)
    await eventually(async () => (probe["quick-jobsDone"] !== undefined ? true : undefined), 5_000)
    expect(probe["slow-jobsDone"]).toBeUndefined()
  }, 20_000)

  test("a delayed job keeps its time across a restart", async () => {
    expect((await api.post("/api/components/quick-jobs/later", cookie)).status).toBe(202)
    await stop()
    await start()
    await running!.componentsStarted
    const [job] = await sql<{ late: boolean }>(`
      select start_after > now() + interval '50 minutes' as late from pgboss.job
      where name = 'component.job' and data->>'job' = 'later'`)
    expect(job?.late).toBe(true)
  }, 30_000)

  test("a scheduled run of a stopped component is dropped, an enqueued one waits", async () => {
    expect((await api.post("/api/admin/components/quick-jobs/disable", cookie)).status).toBe(200)
    const boss = new PgBoss({
      connectionString: Redacted.value(db.config.databaseUrl),
      schema: "pgboss",
      supervise: false,
      schedule: false,
    })
    await boss.start()
    try {
      await boss.send("component.job", {
        component: "quick-jobs",
        job: "work",
        data: { n: 1 },
        scheduled: true,
      })
      await boss.send("component.job", { component: "quick-jobs", job: "work", data: { n: 2 } })
    } finally {
      await boss.stop({ graceful: false, close: true })
    }
    const states = await eventually(async () => {
      const rows = await sql<{ n: string; state: string; parked: string | null }>(`
        select data->'data'->>'n' as n, state, data->>'parked' as parked from pgboss.job
        where name = 'component.job' and data->>'component' = 'quick-jobs' and data->>'job' = 'work'
          and data->'data'->>'n' is not null order by created_on`)
      const scheduled = rows.find((row) => row.n === "1")
      const parked = rows.find((row) => row.n === "2" && row.parked === "true")
      return scheduled?.state === "completed" && parked !== undefined ? rows : undefined
    })
    expect(states.filter((row) => row.n === "1" && row.state !== "completed")).toEqual([])
  })

  test("a parked job keeps its key, and parking it again after a crash adds nothing", async () => {
    const boss = new PgBoss({
      connectionString: Redacted.value(db.config.databaseUrl),
      schema: "pgboss",
      supervise: false,
      schedule: false,
    })
    await boss.start()
    const originals: Array<string | null> = []
    try {
      originals.push(
        await boss.send(
          "component.job",
          { component: "quick-jobs", job: "work", data: { n: 3 } },
          { singletonKey: "quick-jobs:work:k3" },
        ),
        await boss.send("component.job", { component: "quick-jobs", job: "work", data: { n: 4 } }),
      )
    } finally {
      await boss.stop({ graceful: false, close: true })
    }
    const parkedCopies = () =>
      sql<{ n: string; key: string | null }>(`
        select data->'data'->>'n' as n, singleton_key as key from pgboss.job
        where name = 'component.job' and data->'data'->>'n' in ('3', '4')
          and data->>'parked' = 'true' order by n`)
    const done = () =>
      sql<{ state: string }>(
        `select state from pgboss.job where id in ('${originals.join("', '")}')`,
      ).then((rows) =>
        rows.length === 2 && rows.every((row) => row.state === "completed") ? true : undefined,
      )
    const copies = [
      { n: "3", key: "quick-jobs:work:k3" },
      { n: "4", key: null },
    ]
    await eventually(done)
    expect(await parkedCopies()).toEqual(copies)
    // As if the process died after parking it and before marking it done: pg-boss runs it again.
    await sql(
      `update pgboss.job set state = 'retry', start_after = now() where id in ('${originals.join("', '")}')`,
    )
    await eventually(done)
    expect(await parkedCopies()).toEqual(copies)
  })

  test("a job parked while its component starts runs once it is running, not an hour later", async () => {
    expect((await install(await worker("late-park", 0))).status).toBe(200)
    expect((await api.post("/api/admin/components/late-park/disable", cookie)).status).toBe(200)
    // The worker's parked copy waits on a lock this test holds until the component has started.
    // The trigger sits on the queue's own table: on the partitioned parent, creating and dropping
    // it would lock every queue's table, and could deadlock with the server's own job writes.
    const [queue] = await sql<{ table_name: string }>(
      "select table_name from pgboss.queue where name = 'component.job'",
    )
    const table = `pgboss.${queue!.table_name}`
    const held = await db.superuser.reserve()
    await held`select pg_advisory_lock(4242)`
    await sql(`
      create function hold_park() returns trigger language plpgsql as $$
        begin perform pg_advisory_xact_lock(4242); return new; end $$;
      create trigger hold_park before insert on ${table} for each row
        when (new.data->>'component' = 'late-park' and new.data->>'parked' = 'true')
        execute function hold_park();`)
    try {
      const boss = new PgBoss({
        connectionString: Redacted.value(db.config.databaseUrl),
        schema: "pgboss",
        supervise: false,
        schedule: false,
      })
      await boss.start()
      try {
        await boss.send("component.job", { component: "late-park", job: "work", data: {} })
      } finally {
        await boss.stop({ graceful: false, close: true })
      }
      await eventually(async () => {
        const [waiting] = await sql<{ n: number }>(`
          select count(*)::int as n from pg_locks
          where locktype = 'advisory' and objid = 4242 and not granted`)
        return waiting!.n > 0 ? true : undefined
      })
      expect((await api.confirmed("/api/admin/components/late-park/enable", cookie)).status).toBe(
        200,
      )
    } finally {
      await held`select pg_advisory_unlock_all()`
      held.release()
      await sql(`
        drop trigger hold_park on ${table};
        drop function hold_park();`)
    }
    await eventually(async () => (probe["late-parkDone"] !== undefined ? true : undefined))
  }, 30_000)

  const overrun = () =>
    buildCustom(
      bundled,
      "overrun",
      `export default { activate: async (host) => {
        const log = (globalThis.overrunLog ??= [])
        host.jobs.handle("stubborn", async (_data, { signal }) => {
          log.push(["stubborn-start", Date.now()])
          await new Promise((resolve) => setTimeout(resolve, 3000))
          log.push(["stubborn-end", Date.now(), signal.aborted])
        }, { timeLimitMs: 300 })
        host.jobs.handle("endless", async () => {
          log.push(["endless-start", Date.now()])
          await new Promise(() => {})
        }, { timeLimitMs: 300 })
        host.jobs.handle("next", async (data) => { log.push(["next-" + data.n, Date.now()]) })
        host.http.route("POST", "/run/:job", async ({ params, request }) => {
          await host.jobs.enqueue(params.job, await request.json())
          return new Response(null, { status: 202 })
        })
      } }`,
      { contributes: { jobs: [{ name: "stubborn" }, { name: "endless" }, { name: "next" }] } },
    )

  const logged = (name: string) =>
    eventually(async () =>
      ((probe.overrunLog ?? []) as Array<[string, number, boolean?]>).find(
        ([event]) => event === name,
      ),
    )

  test("a job past its limit is told to stop, and keeps its slot until it does", async () => {
    expect((await install(await overrun())).status).toBe(200)
    await api.post("/api/components/overrun/run/stubborn", cookie, {})
    await logged("stubborn-start")
    await api.post("/api/components/overrun/run/next", cookie, { n: 1 })
    const [, ended, aborted] = (await logged("stubborn-end"))!
    const [, nextStarted] = (await logged("next-1"))!
    expect(aborted).toBe(true)
    expect(nextStarted).toBeGreaterThanOrEqual(ended)
  }, 20_000)

  test("one that never stops gives the slot back after the cap, and the owner is told", async () => {
    await api.post("/api/components/overrun/run/endless", cookie, {})
    const [, started] = (await logged("endless-start"))!
    await api.post("/api/components/overrun/run/next", cookie, { n: 2 })
    const [, nextStarted] = (await logged("next-2"))!
    // Its 300 ms limit, then the 5 s cap, before the slot is given back.
    expect(nextStarted - started).toBeGreaterThanOrEqual(5_000)
    expect((await statusOf("overrun"))?.lastError).toContain("Job endless kept running")
  }, 20_000)

  test("the queue retries with backoff", async () => {
    const [queue] = await sql<{ retry_limit: number; retry_backoff: boolean }>(
      "select retry_limit, retry_backoff from pgboss.queue where name = 'component.job'",
    )
    expect(queue).toEqual({ retry_limit: 5, retry_backoff: true })
  })
})

describe("requests and statements", () => {
  test("request bodies are capped per route, and hooks take less", async () => {
    const file = await buildCustom(
      bundled,
      "bodies",
      `export default { activate: async (host) => {
        const size = async ({ request }) => new Response(String((await request.arrayBuffer()).byteLength))
        host.http.route("POST", "/default", size)
        host.http.route("POST", "/large", size, { maxBodyBytes: 26 * 1024 * 1024 })
        host.http.hook("POST", "/hook", size)
      } }`,
    )
    expect((await install(file)).status).toBe(200)
    const post = (path: string, bytes: number, chunked = false) =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: { cookie, origin },
        body: chunked
          ? new ReadableStream({
              start(controller) {
                for (let sent = 0; sent < bytes; sent += 1024 * 1024) {
                  controller.enqueue(new Uint8Array(Math.min(1024 * 1024, bytes - sent)))
                }
                controller.close()
              },
            })
          : new Uint8Array(bytes),
      })
    expect((await post("/api/components/bodies/default", 11 * 1024 * 1024)).status).toBe(413)
    expect((await post("/api/components/bodies/default", 11 * 1024 * 1024, true)).status).toBe(413)
    const large = await post("/api/components/bodies/large", 20 * 1024 * 1024)
    expect(await large.text()).toBe(String(20 * 1024 * 1024))
    expect((await post("/hooks/bodies/hook", 2 * 1024 * 1024)).status).toBe(413)
    expect(await (await post("/hooks/bodies/hook", 1024)).text()).toBe("1024")
  })

  test("a long statement or an idle transaction cannot hold a pooled connection", async () => {
    const file = await buildCustom(
      bundled,
      "long-sql",
      `export default { activate: async (host) => {
        host.http.route("GET", "/sleep", async () => {
          try { await host.db.query("select pg_sleep(5)"); return new Response("finished") }
          catch (error) { return new Response(String(error.message)) }
        })
        host.http.route("GET", "/idle", async () => {
          try {
            await host.db.transaction(async (tx) => {
              await new Promise((resolve) => setTimeout(resolve, 2500))
              await tx.query("select 1")
            })
            return new Response("finished")
          } catch (error) { return new Response("ended") }
        })
      } }`,
    )
    expect((await install(file)).status).toBe(200)
    const started = Date.now()
    // Cut off by the statement timeout well before pg_sleep(5) would return.
    expect(await (await api.get("/api/components/long-sql/sleep", cookie)).text()).not.toBe(
      "finished",
    )
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(await (await api.get("/api/components/long-sql/idle", cookie)).text()).toBe("ended")
  })
})

describe("starting", () => {
  test("the server is ready before a slow component has started", async () => {
    const file = await buildCustom(
      bundled,
      "slow-boot",
      `export default { activate: async () => { await new Promise((resolve) => setTimeout(resolve, 1200)) } }`,
    )
    expect((await install(file)).status).toBe(200)
    await stop()
    await start()
    let settled = false
    void running!.componentsStarted.then(() => (settled = true))
    expect((await api.get("/readyz", null)).status).toBe(200)
    expect(settled).toBe(false)
    await running!.componentsStarted
    expect(await statusOf("slow-boot")).toMatchObject({ active: true })
  }, 30_000)

  test("a stored package this server version does not fit is not started", async () => {
    await sql(
      `update components set manifest = jsonb_set(manifest, '{engines,audit}', '">=99.0.0"') where id = 'slow-boot'`,
    )
    await stop()
    await start()
    await running!.componentsStarted
    const row = await statusOf("slow-boot")
    expect(row).toMatchObject({ status: "failed", active: false })
    expect(row?.lastError).toContain("needs audit >=99.0.0")
  }, 30_000)
})

describe("installing", () => {
  test("an older version is refused over an uninstalled newer one's data", async () => {
    const newer = await buildCustom(
      bundled,
      "regress",
      "export default { activate: async () => {} }",
      {
        version: "2.0.0",
      },
    )
    expect((await install(newer)).status).toBe(200)
    expect((await api.post("/api/admin/components/regress/uninstall", cookie)).status).toBe(200)
    const older = await buildCustom(
      bundled,
      "regress",
      "export default { activate: async () => {} }",
    )
    const response = await install(older)
    expect(response.status).toBe(422)
    expect(((await response.json()) as { message: string }).message).toContain("purge")
  })

  const reauthenticate = (body: Record<string, string>) =>
    fetch(`${origin}/api/auth/reauthenticate`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ action: "components.manage", ...body }),
    })

  test("a code does not replace the password of an account that has one", async () => {
    const response = await reauthenticate({ code: "123456" })
    expect(response.status).toBe(422)
    expect(((await response.json()) as { message: string }).message).toBe(
      "Enter your password to confirm",
    )
  })

  test("parallel wrong confirmations are counted one by one, and audited", async () => {
    const responses = await Promise.all(
      Array.from({ length: 20 }, () => reauthenticate({ password: "a wrong guess here" })),
    )
    const statuses = responses.map((response) => response.status).toSorted()
    expect(statuses.filter((status) => status === 403)).toHaveLength(10)
    expect(statuses.filter((status) => status === 429)).toHaveLength(10)
    expect(await trailCount("auth.reauthentication_failed")).toBe(10)
  })
})
