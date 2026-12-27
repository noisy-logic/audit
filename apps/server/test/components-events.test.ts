/**
 * Durable events while subscribers come and go, through the real server: a subscriber that is
 * disabled, failing, blocked or updated gets what it missed in order without holding up the
 * others; an event that fails at every attempt waits for the owner, who sees and retries it;
 * purge drops the queue; a component that starts subscribing gets a `created` event for each
 * existing project. Also `RolesChanged` on lifecycle changes that change rights, and the admin
 * side of delegations.
 *
 * The test components run in this process and report what they got through `globalThis`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, eventually, freePort, signIn } from "./component-helpers.ts"

let db: TestDatabase
let running: RunningServer | undefined
let api: ReturnType<typeof client>
let owner: Person
let cookie: string
let origin: string

/** One handled event: its id, the project, the kind, the project's version, the code's version. */
type Got = readonly [string, string, string, number, string]

interface Reports {
  /** What each component handled, in order. */
  readonly got: Record<string, Array<Got>>
  /** Attempts per component, handled or not. */
  readonly tries: Record<string, number>
  /**
   * Per component: fail every event (`true`), or those about one project (its id) or about
   * restricted projects (`"restricted"`).
   */
  readonly fail: Record<string, true | string>
  readonly roles: Array<ReadonlyArray<string>>
}

const reports: Reports = { got: {}, tries: {}, fail: {}, roles: [] }
;(globalThis as { eventsTest?: Reports }).eventsTest = reports

/** A component that handles `ProjectChanged` durably and reports it under its id. */
const subscriber = (id: string, code = "v1") => `export default { activate: async (host) => {
  const reports = globalThis.eventsTest
  host.events.on("ProjectChanged", async (event) => {
    reports.tries[${JSON.stringify(id)}] = (reports.tries[${JSON.stringify(id)}] ?? 0) + 1
    const fail = reports.fail[${JSON.stringify(id)}]
    if (fail === true || fail === event.entityId || fail === event.data.visibility) throw new Error("not now")
    ;(reports.got[${JSON.stringify(id)}] ??= []).push(
      [event.id, event.entityId, event.data.kind, event.data.version, ${JSON.stringify(code)}])
  }, { durable: true })
} }`

const SUBSCRIBES = { events: { subscribe: [{ type: "ProjectChanged", durable: true }] } }

const build = (id: string, server: string, manifest: Record<string, unknown> = {}) =>
  buildCustom(db.config.componentsDir, id, server, manifest)

const install = async (file: string) => {
  const response = await api.install(file, cookie)
  expect(response.status).toBe(200)
  return (await response.json()) as { status: string }
}

const got = (id: string) => reports.got[id] ?? []

/** What `id` handled about `project`: its versions and kinds, in the order handled. */
const history = (id: string, project: string) =>
  got(id)
    .filter(([, entityId]) => entityId === project)
    .map(([, , kind, version]) => `${kind}@${version}`)

/** Waits until `id` handled `count` events about `project`. */
const handled = (id: string, project: string, count: number) =>
  eventually(async () => (history(id, project).length >= count ? true : undefined), 10_000)

const createProject = async (
  name: string,
  visibility: "workspace" | "restricted" = "workspace",
) => {
  const response = await api.post("/api/projects", cookie, { name, visibility })
  expect(response.status).toBe(200)
  return ((await response.json()) as { id: string }).id
}

const rename = async (project: string, name: string) =>
  expect((await api.patch(`/api/projects/${project}`, cookie, { name })).status).toBe(200)

const queued = async (id: string) =>
  (
    await db.superuser<
      { count: number }[]
    >`select count(*)::int as count from component_events where component_id = ${id}`
  )[0]!.count

beforeAll(async () => {
  db = await makeTestDatabase()
  owner = await setupWorkspace(db)
  await mkdir(db.config.componentsDir, { recursive: true })
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer(
    { ...db.config, port, url: new URL(origin) },
    {
      gracefulStopMs: 500,
      componentDelivery: {
        leaseMs: 2_000,
        retryMs: 100,
        retryMaxMs: 400,
        attempts: 6,
        pollMs: 100,
      },
    },
  )
  await running.componentsStarted
  cookie = await signIn(origin, owner.email)
}, 60_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("subscribers that come and go", () => {
  let alpha: string

  test("a disabled subscriber gets what it missed, in order, and others are not held up", async () => {
    await install(await build("steady", subscriber("steady"), { contributes: SUBSCRIBES }))
    await install(await build("lagging", subscriber("lagging"), { contributes: SUBSCRIBES }))
    alpha = await createProject("Alpha")
    await handled("steady", alpha, 1)
    await handled("lagging", alpha, 1)

    expect((await api.post("/api/admin/components/lagging/disable", cookie)).status).toBe(200)
    await rename(alpha, "Alpha 2")
    await rename(alpha, "Alpha 3")
    await handled("steady", alpha, 3)
    expect(history("lagging", alpha)).toEqual(["created@1"])

    expect((await api.confirmed("/api/admin/components/lagging/enable", cookie)).status).toBe(200)
    await handled("lagging", alpha, 3)
    expect(history("lagging", alpha)).toEqual(["created@1", "updated@2", "updated@3"])
    // The same event reached both with the same id.
    expect(got("lagging").map(([id]) => id)).toEqual(got("steady").map(([id]) => id))
  })

  test("a subscriber failing for a while is retried until it handles the event", async () => {
    reports.fail.lagging = true
    const before = reports.tries.lagging ?? 0
    await rename(alpha, "Alpha 4")
    await handled("steady", alpha, 4)
    await eventually(async () => ((reports.tries.lagging ?? 0) >= before + 3 ? true : undefined))
    expect(history("lagging", alpha)).toHaveLength(3)
    delete reports.fail.lagging
    await handled("lagging", alpha, 4)
    expect(history("lagging", alpha)).toEqual(["created@1", "updated@2", "updated@3", "updated@4"])
  })

  test("an event failing at every attempt waits for the owner, holding up only its item", async () => {
    reports.fail.lagging = "restricted"
    const beta = await createProject("Beta", "restricted")
    await rename(beta, "Beta 2")
    await rename(alpha, "Alpha 5")
    await handled("steady", beta, 2)
    // Another item goes on while this one is stuck.
    await handled("lagging", alpha, 5)

    const backlog = await eventually(async () => {
      const response = await api.get("/api/admin/components/lagging/events", cookie)
      expect(response.status).toBe(200)
      const body = (await response.json()) as {
        waiting: number
        failed: ReadonlyArray<{ eventId: string; itemId: string; attempts: number; error: string }>
      }
      return body.failed.length > 0 ? body : undefined
    })
    expect(backlog.failed).toEqual([
      expect.objectContaining({
        itemId: beta,
        attempts: 6,
        error: "not now",
        type: "ProjectChanged",
      }),
    ])
    // The rename waits behind the failed creation.
    expect(backlog.waiting).toBe(1)
    expect(history("lagging", beta)).toEqual([])
    // The note on the component is written right after the event is set aside.
    const note = await eventually(async () => {
      const list = (await (await api.get("/api/admin/components", cookie)).json()) as {
        installed: ReadonlyArray<{ id: string; lastError: string | null }>
      }
      return list.installed.find((row) => row.id === "lagging")?.lastError ?? undefined
    })
    expect(note).toContain("waits for the owner to retry it")

    delete reports.fail.lagging
    const retried = await api.post("/api/admin/components/lagging/events/retry", cookie, {
      eventId: backlog.failed[0]!.eventId,
    })
    expect(retried.status).toBe(200)
    expect(await retried.json()).toEqual({ retried: 1 })
    await handled("lagging", beta, 2)
    expect(history("lagging", beta)).toEqual(["created@1", "updated@2"])
    expect((await api.post("/api/admin/components/lagging/events/retry", cookie, {})).status).toBe(
      404,
    )
    const [entry] = await db.superuser<
      { actor_id: string; meta: { details: { count: number } } }[]
    >`select actor_id, meta from trail_events where action = 'component.events.retried'`
    expect(entry?.actor_id).toBe(owner.userId)
  })

  test("a blocked subscriber, updated meanwhile, gets the events in order with its new code, and what existed before it", async () => {
    const requires = { requires: { "feed.items": "^1.0.0" }, contributes: SUBSCRIBES }
    expect((await install(await build("needy", subscriber("needy"), requires))).status).toBe(
      "blocked",
    )
    const gamma = await createProject("Gamma")
    await rename(gamma, "Gamma 2")
    expect(
      (
        await install(
          await build("needy", subscriber("needy", "v2"), { ...requires, version: "1.0.1" }),
        )
      ).status,
    ).toBe("blocked")
    await rename(gamma, "Gamma 3")
    expect(got("needy")).toEqual([])

    await install(
      await build(
        "feed",
        `export default { activate: async (host) => {
          host.services.provide({ id: "feed.items", version: "1.0.0" }, { ping: async () => "pong" })
        } }`,
        { provides: { "feed.items": "1.0.0" } },
      ),
    )
    await handled("needy", gamma, 3)
    expect(history("needy", gamma)).toEqual(["created@1", "updated@2", "updated@3"])
    // A project older than its install: once, as created.
    expect(history("needy", alpha)).toEqual(["created@5"])
    expect(new Set(got("needy").map(([, , , , code]) => code))).toEqual(new Set(["v2"]))
  })

  test("a component updated to subscribe gets a created event for each existing project", async () => {
    await install(await build("late", `export default { activate: async () => {} }`))
    const projects = await db.superuser<{ id: string }[]>`select id from projects order by id`
    expect(projects).toHaveLength(3)
    await install(
      await build("late", subscriber("late"), { version: "1.0.1", contributes: SUBSCRIBES }),
    )
    await eventually(async () => (got("late").length >= 3 ? true : undefined))
    expect(
      got("late")
        .map(([, project, kind]) => [project, kind])
        .toSorted(),
    ).toEqual(projects.map(({ id }) => [id, "created"]).toSorted())
    // A new project afterwards: once.
    const delta = await createProject("Delta")
    await handled("late", delta, 1)
    expect(history("late", delta)).toEqual(["created@1"])
  })

  test("purge drops the queue of the events it still had", async () => {
    expect((await api.post("/api/admin/components/lagging/disable", cookie)).status).toBe(200)
    await rename(alpha, "Alpha 6")
    expect(await queued("lagging")).toBe(1)
    expect((await api.post("/api/admin/components/lagging/uninstall", cookie)).status).toBe(200)
    // Uninstalled: kept, and nothing new is queued for it.
    await rename(alpha, "Alpha 7")
    expect(await queued("lagging")).toBe(1)
    expect(
      (await api.post("/api/admin/components/lagging/purge", cookie, { confirm: "lagging" }))
        .status,
    ).toBe(200)
    expect(await queued("lagging")).toBe(0)
  })
})

describe("rights", () => {
  test("installing, enabling, disabling and purging a component whose permissions people hold tells their connections", async () => {
    const member = await addPerson(db, owner, "Mia Member", "member")
    await install(
      await build(
        "watcher",
        `export default { activate: async (host) => {
          host.events.on("RolesChanged", async (event) => {
            globalThis.eventsTest.roles.push(event.data.userIds.toSorted())
          }, { durable: true })
        } }`,
        { contributes: { events: { subscribe: [{ type: "RolesChanged", durable: true }] } } },
      ),
    )
    await install(
      await build("gated", `export default { activate: async () => {} }`, {
        contributes: {
          permissions: [
            {
              name: "view",
              scope: "workspace",
              grantable: true,
              defaultRoles: ["owner", "admin", "member"],
              title: "View",
            },
          ],
        },
      }),
    )
    const holders: ReadonlyArray<string> = [owner.userId, member.userId].toSorted()
    const announced = async (count: number) =>
      eventually(async () => (reports.roles.length >= count ? reports.roles : undefined))
    // Its permissions, registered as it started, reach the holders of their default roles.
    await eventually(async () =>
      reports.roles.some((userIds) => userIds.join() === holders.join()) ? true : undefined,
    )
    const seen = reports.roles.length

    expect((await api.post("/api/admin/components/gated/disable", cookie)).status).toBe(200)
    expect((await announced(seen + 1))[seen]).toEqual(holders)
    expect((await api.confirmed("/api/admin/components/gated/enable", cookie)).status).toBe(200)
    expect((await announced(seen + 2))[seen + 1]).toEqual(holders)
    expect((await api.post("/api/admin/components/gated/uninstall", cookie)).status).toBe(200)
    expect((await announced(seen + 3))[seen + 2]).toEqual(holders)
    expect(
      (await api.post("/api/admin/components/gated/purge", cookie, { confirm: "gated" })).status,
    ).toBe(200)
    expect((await announced(seen + 4))[seen + 3]).toEqual(holders)
    // A component holding no one's rights changes nobody's.
    expect((await api.post("/api/admin/components/steady/disable", cookie)).status).toBe(200)
    expect(reports.roles).toHaveLength(seen + 4)
  })
})

describe("delegations", () => {
  test("an admin sees anyone's delegations and revokes them, recorded as theirs; others may not", async () => {
    const dee = await addPerson(db, owner, "Dee Legate", "member")
    const deeCookie = await signIn(origin, dee.email)
    await install(
      await build(
        "agent",
        `export default { activate: async (host) => {
          host.http.route("POST", "/consent", async ({ person }) =>
            new Response(await host.delegations.grant(person, "Sync your calendar")))
        } }`,
      ),
    )
    const grant = async (who: string) =>
      (await api.post("/api/components/agent/consent", who)).text()
    const first = await grant(deeCookie)
    const second = await grant(deeCookie)
    const owners = await grant(cookie)

    expect((await api.get("/api/admin/delegations", deeCookie)).status).toBe(403)
    expect((await api.post(`/api/admin/delegations/${owners}/revoke`, deeCookie)).status).toBe(403)

    const ids = async (path: string) =>
      ((await (await api.get(path, cookie)).json()) as Array<{ id: string }>)
        .map((row) => row.id)
        .toSorted()
    expect(await ids("/api/admin/delegations")).toEqual([first, second, owners].toSorted())
    expect(await ids(`/api/admin/delegations?userId=${dee.userId}`)).toEqual(
      [first, second].toSorted(),
    )

    expect((await api.post(`/api/admin/delegations/${second}/revoke`, cookie)).status).toBe(200)
    expect(
      (await api.post(`/api/admin/delegations/${crypto.randomUUID()}/revoke`, cookie)).status,
    ).toBe(404)
    const hers = (await (await api.get("/api/delegations", deeCookie)).json()) as Array<{
      id: string
      userId: string
      revokedAt: string | null
    }>
    expect(hers.find((row) => row.id === second)).toMatchObject({
      userId: dee.userId,
      revokedAt: expect.any(String),
    })
    expect(hers.find((row) => row.id === first)?.revokedAt).toBeNull()

    const [entry] = await db.superuser<{ actor_id: string; meta: Record<string, unknown> }[]>`
      select actor_id, meta from trail_events where action = 'component.delegation.revoke'`
    expect(entry?.actor_id).toBe(owner.userId)
    expect(JSON.stringify(entry?.meta)).toContain(dee.userId)
  })
})
