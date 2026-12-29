/**
 * The bundled graph's lifecycle on a real server, after it took the built-in graph's place: a
 * workspace that existed at the first start (an upgraded one) has it on, a database no one set up
 * yet keeps nothing of it; disabled, its routes and pages are gone and come back with it;
 * uninstalled and installed again it finds its layouts; `COMPONENTS=false` keeps them and runs none
 * of it; purged, it takes its layouts and nothing of core's, and only the store brings it back,
 * empty; a start that died between the core migration and the adoption adopts on the next one; two
 * servers starting at once adopt it once.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createDoc } from "@audit/application/docs/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { client, freePort, signIn, spawnServer } from "@audit/server/test/component-helpers.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { readdir } from "node:fs/promises"

// A real server and restarts.
setDefaultTimeout(120_000)

const BASE = "/api/components/graph"

let db: TestDatabase
let running: RunningServer | undefined
let api: ReturnType<typeof client>
let origin: string
let owner: Person
let ben: Person
let ownerCookie: string
let benCookie: string
let docId: string

const start = async (components = true) => {
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer(
    { ...db.config, port, url: new URL(origin), components },
    { gracefulStopMs: 500 },
  )
  await running.componentsStarted
  api = client(origin)
  ownerCookie = await signIn(origin, owner.email)
  benCookie = await signIn(origin, ben.email)
}

const stop = async () => {
  await running?.stop()
  running = undefined
}

const status = async () =>
  (await db.superuser`select status from public.components where id = 'graph'`)[0]?.status as
    | string
    | undefined

const admin = (action: string) =>
  action === "enable"
    ? api.confirmed(`/api/admin/components/graph/enable`, ownerCookie)
    : api.post(`/api/admin/components/graph/${action}`, ownerCookie)

/** Ben's layouts by name, or the status when the graph does not answer. */
const layouts = async () => {
  const response = await api.get(`${BASE}/layouts`, benCookie)
  if (response.status !== 200) return response.status
  return ((await response.json()) as ReadonlyArray<{ name: string }>).map((layout) => layout.name)
}

const entityCounts = async () =>
  Object.fromEntries(
    (
      await db.superuser`
        select type, count(*)::int as n from public.entities group by type order by type`
    ).map((row: { type: string; n: number }) => [row.type, row.n]),
  )

beforeAll(async () => {
  db = await makeTestDatabase()
  owner = await setupWorkspace(db)
  ben = await addPerson(db, owner, "Ben", "member")
  docId = (
    await runAs(
      db,
      owner.actor,
    )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Kestrel notes" }))
  ).id
  await start()
}, 120_000)

afterAll(async () => {
  await stop()
  await db?.drop()
})

describe("the adopted graph", () => {
  test("is on where the workspace existed at the first start, and answers at once", async () => {
    expect(await status()).toBe("enabled")
    const graph = await api.get(`${BASE}/graph?root=${docId}`, benCookie)
    expect(graph.status).toBe(200)
    const saved = await api.post(`${BASE}/layouts`, benCookie, {
      name: "Kestrel map",
      filters: { root: docId },
      positions: { [docId]: [0, 0] },
    })
    expect(saved.status).toBe(201)
    expect(await layouts()).toEqual(["Kestrel map"])
  })

  test("disabled, its routes and pages are gone; enabled, all is back", async () => {
    expect((await admin("disable")).status).toBe(200)
    expect(await layouts()).toBe(404)
    expect((await api.get(`${BASE}/graph`, benCookie)).status).toBe(404)
    expect((await fetch(`${origin}/graph`, { redirect: "manual" })).status).not.toBe(302)
    expect((await admin("enable")).status).toBe(200)
    expect(await layouts()).toEqual(["Kestrel map"])
    expect((await fetch(`${origin}/graph`, { redirect: "manual" })).status).toBe(302)
  })

  test("uninstalled and installed again, it finds its layouts", async () => {
    expect((await admin("uninstall")).status).toBe(200)
    expect(await status()).toBe("uninstalled")
    expect(await layouts()).toBe(404)
    const [file = ""] = (await readdir(db.config.componentsDir)).filter((name) =>
      name.startsWith("graph-"),
    )
    expect((await api.install(file, ownerCookie)).status).toBe(200)
    expect(await status()).toBe("enabled")
    expect(await layouts()).toEqual(["Kestrel map"])
  })

  test("with COMPONENTS=false its layouts stay and none of it runs", async () => {
    await stop()
    await start(false)
    expect(await status()).toBe("enabled")
    expect(await layouts()).toBe(404)
    await stop()
    await start()
    expect(await layouts()).toEqual(["Kestrel map"])
  })

  test("a start that died between the core migration and the adoption adopts on the next", async () => {
    await stop()
    // The adoption is one transaction: a crash in it leaves the schema and no component row.
    await db.superuser`delete from public.components where id = 'graph'`
    await start()
    expect(await status()).toBe("enabled")
    const migrations = await db.superuser`
      select name from public.component_migrations where component_id = 'graph' order by name`
    expect(migrations.map((row: { name: string }) => row.name)).toEqual(["0001_graph.sql"])
    expect(await layouts()).toEqual(["Kestrel map"])
  })

  test("purged, it takes its layouts and nothing of core's; only the store brings it back, empty", async () => {
    const before = await entityCounts()
    const references = await db.superuser`select count(*)::int as n from public."references"`
    expect((await admin("uninstall")).status).toBe(200)
    const purged = await api.post("/api/admin/components/graph/purge", ownerCookie, {
      confirm: "graph",
    })
    expect(purged.status).toBe(200)
    expect(await entityCounts()).toEqual(before)
    expect(await db.superuser`select count(*)::int as n from public."references"`).toEqual(
      references,
    )
    expect(
      await db.superuser`select 1 from pg_namespace where nspname = 'component_graph'`,
    ).toEqual([])

    await stop()
    await start()
    expect(await status()).toBeUndefined()
    expect((await api.installOfficial("graph", ownerCookie)).status).toBe(200)
    expect(await layouts()).toEqual([])
  })
})

test("a database no one set up keeps nothing of it, with two servers starting at once", async () => {
  const fresh = await makeTestDatabase()
  const servers = await Promise.all([spawnServer(fresh.config), spawnServer(fresh.config)])
  try {
    expect(await fresh.superuser`select id from public.components`).toEqual([])
    expect(
      await fresh.superuser`select 1 from pg_namespace where nspname = 'component_graph'`,
    ).toEqual([])
    expect(
      await fresh.superuser`select action from public.trail_events where starts_with(action, 'component.')`,
    ).toEqual([])
  } finally {
    await Promise.all(servers.map((server) => server.crash()))
    await fresh.drop()
  }
})

test("two servers starting at once on an upgraded workspace adopt it once, on", async () => {
  const fresh = await makeTestDatabase()
  await setupWorkspace(fresh)
  const servers = await Promise.all([spawnServer(fresh.config), spawnServer(fresh.config)])
  try {
    expect(
      await fresh.superuser`select id, status, last_error from public.components where id = 'graph'`,
    ).toEqual([{ id: "graph", status: "enabled", last_error: null }])
    const adopted = await fresh.superuser`
      select count(*)::int as n from public.trail_events where action = 'component.adopted'
        and meta -> 'details' ->> 'componentId' = 'graph'`
    expect(adopted[0]?.n).toBe(1)
    const migrations = await fresh.superuser`
      select name from public.component_migrations where component_id = 'graph'`
    expect(migrations.map((row: { name: string }) => row.name)).toEqual(["0001_graph.sql"])
  } finally {
    await Promise.all(servers.map((server) => server.crash()))
    await fresh.drop()
  }
})
