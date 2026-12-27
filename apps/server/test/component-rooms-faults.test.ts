/**
 * What goes wrong around Rooms and Rooms report, each on its own: a missing, wrong or circular
 * requirement, a manifest that declares what the code does not register and the reverse, two
 * components claiming the same names, a broken component beside working ones across a restart,
 * and the report's operator command and demo data in a one-off process. Then what the scenario
 * test found: indexed text, one's own export and project-scoped permissions.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { ComponentRuntime, ComponentStore } from "@audit/application/components/ports"
import { CurrentActor } from "@audit/domain/actor"
import { componentRuntimeLayer } from "@audit/infrastructure/components/runtime"
import { AuthProviders } from "@audit/application/auth/provider"
import { providerHttpLayer } from "@audit/infrastructure/auth/provider-http"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { join } from "node:path"
import pkg from "../package.json" with { type: "json" }
import { makeInfrastructureLayer } from "../src/composition/layers.ts"
import {
  as,
  componentOf,
  custom,
  installOk,
  json,
  removeVariants,
  REPORT_DIR,
  ROOMS_DIR,
  startTestServer,
  type TestServer,
  variant,
  assignRole,
} from "./rooms-world.ts"

let server: TestServer

const owner = () => as(server, server.ownerCookie)

beforeAll(async () => {
  server = await startTestServer()
}, 120_000)

afterAll(async () => {
  await server?.stop()
  await removeVariants()
})

const statusOf = async (id: string) => {
  const component = await componentOf(server, id)
  return { status: component?.status, lastError: component?.lastError ?? null }
}

/** Runs `audit <args>` in its own process against the test server's database. */
const cli = async (...args: ReadonlyArray<string>) => {
  const config = server.db.config
  const child = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), ...args], {
    env: {
      ...process.env,
      AUDIT_URL: server.origin,
      DATABASE_URL: Redacted.value(config.databaseUrl),
      AUDIT_SECRET_KEY: Redacted.value(config.secretKey),
      DATA_DIR: config.dataDir,
      COMPONENTS_DIR: config.componentsDir,
      WEB_DIST: config.webDist,
      LOG_LEVEL: "error",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { code, output: `${stdout}${stderr}` }
}

const SDK = `import { defineComponent, serviceRef } from "@audit/component-sdk/server"\n`

/** One of two components that each require the other's service. */
const loop = (id: string, other: string) =>
  custom(
    id,
    `${SDK}export default defineComponent({ register: (host) => {
  host.services.provide(serviceRef("${id}.thing", "1.0.0"), { ping: async () => "pong" })
} })
`,
    { provides: { [`${id}.thing`]: "1.0.0" }, requires: { [`${other}.thing`]: "^1.0.0" } },
  )

/** A component with an item type `room` and the alias `/r/:id`, which answers with its id. */
const typed = (id: string) =>
  custom(
    id,
    `${SDK}export default defineComponent({ register: (host) => {
host.items.define("room", { routes: async (ids) => ids.map((itemId) => ({ id: itemId, href: "/r/" + itemId })) })
host.http.hook("GET", "/r/:id", async ({ params }) => new Response("${id} " + params.id))
} })
`,
    {
      contributes: {
        itemTypes: [{ name: "room", title: "Room", icon: "door-open" }],
        aliases: [{ path: "/r/:id" }],
      },
    },
  )

describe("requirements", () => {
  test("the report without Rooms is blocked and says why; Rooms unblocks it", async () => {
    expect((await server.install(REPORT_DIR)).status).toBe(200)
    expect(await statusOf("rooms-report")).toEqual({
      status: "blocked",
      lastError: "It requires rooms.availability ^1.0.0, which no running component provides",
    })
    await installOk(server, ROOMS_DIR)
    expect(await statusOf("rooms-report")).toEqual({ status: "enabled", lastError: null })
  }, 60_000)

  test("a report needing another major version of the service is blocked", async () => {
    const needsTwo = await variant(REPORT_DIR, {
      manifest: (manifest) => ({
        ...manifest,
        id: "rooms-report-two",
        requires: { "rooms.availability": "^2.0.0" },
      }),
    })
    expect((await server.install(needsTwo)).status).toBe(200)
    expect(await statusOf("rooms-report-two")).toEqual({
      status: "blocked",
      lastError: "It requires rooms.availability ^2.0.0; rooms provides 1.2.0",
    })
  }, 60_000)

  test("two components requiring each other are both blocked, and say so", async () => {
    expect((await server.install(await loop("loop-a", "loop-b"))).status).toBe(200)
    expect((await server.install(await loop("loop-b", "loop-a"))).status).toBe(200)
    expect(await statusOf("loop-b")).toEqual({
      status: "blocked",
      lastError:
        "It requires loop-a.thing ^1.0.0 from loop-a, which requires a service of loop-b in turn: neither can start until one of them drops that requirement",
    })
    expect((await statusOf("loop-a")).status).toBe("blocked")
    expect((await owner().get("/readyz")).status).toBe(200)
  }, 60_000)
})

describe("manifest and code", () => {
  test("a manifest declaring a job the code does not handle fails; Rooms runs on", async () => {
    const dir = await custom(
      "says-more",
      `${SDK}export default defineComponent({ register: () => {} })\n`,
      { contributes: { jobs: [{ name: "nightly" }] } },
    )
    expect((await server.install(dir)).status).toBe(422)
    expect(await statusOf("says-more")).toEqual({
      status: "failed",
      lastError:
        "Its code does not match its manifest: it declares job nightly but its code does not register it",
    })
    expect((await statusOf("rooms")).status).toBe("enabled")
  }, 60_000)

  test("code registering a hook its manifest does not declare fails", async () => {
    const dir = await custom(
      "does-more",
      `${SDK}export default defineComponent({ register: (host) => {
  host.hooks.before("task.beforeCreate", async (input) => ({ title: input.title }))
} })
`,
    )
    expect((await server.install(dir)).status).toBe(422)
    expect(await statusOf("does-more")).toEqual({
      status: "failed",
      lastError:
        "Its code does not match its manifest: it registers hook task.beforeCreate, which its manifest does not declare",
    })
  }, 60_000)
})

describe("claims", () => {
  test("an item type name is the component's own: two `room`s are two types", async () => {
    await installOk(server, await typed("rooms-a"))
    const types = await server.db.superuser.unsafe<Array<{ type: string }>>(
      "select type from public.entity_types where type like '%:room' order by type",
    )
    expect(types.map((row) => row.type)).toEqual(["rooms-a:room", "rooms:room"])
  }, 60_000)

  test("a second component claiming a served alias is refused, the first keeps it", async () => {
    const response = await server.install(await typed("rooms-b"))
    expect(response.status).toBe(422)
    expect(await statusOf("rooms-b")).toEqual({
      status: "failed",
      lastError: "Its alias /r/:id is already served by rooms-a",
    })
    expect(await (await fetch(`${server.origin}/r/42`)).text()).toBe("rooms-a 42")
  }, 60_000)

  test("a second component claiming a link pattern is refused, naming the first", async () => {
    const claim = await custom(
      "rooms-cards",
      `${SDK}export default defineComponent({ register: (host) => {
host.links.provide("room", { parse: (url) => url.pathname, resolve: async () => ({}) })
} })
`,
      {
        contributes: {
          links: [{ id: "room", title: "Room", patterns: ["https://rooms.example/r/:id"] }],
        },
      },
    )
    expect((await server.install(claim)).status).toBe(422)
    expect(await statusOf("rooms-cards")).toEqual({
      status: "failed",
      lastError: "Its link pattern https://rooms.example/r/:id is already claimed by rooms",
    })
  }, 60_000)
})

describe("one broken component", () => {
  test("does not stop the others, the server or a restart", async () => {
    const dir = await custom(
      "broken",
      `${SDK}export default defineComponent({ activate: async () => { throw new Error("broken on purpose") } })\n`,
    )
    expect((await server.install(dir)).status).toBe(422)
    await server.restart()
    expect((await owner().get("/readyz")).status).toBe(200)
    expect(await statusOf("broken")).toEqual({
      status: "failed",
      lastError: "broken on purpose",
    })
    expect(await statusOf("rooms")).toEqual({ status: "enabled", lastError: null })
    expect(await statusOf("rooms-report")).toEqual({ status: "enabled", lastError: null })
    expect((await owner().get("/api/components/rooms-report/today?day=2027-01-01")).status).toBe(
      200,
    )
  }, 120_000)
})

describe("the report's operator command and demo data", () => {
  test("the command runs in a one-off process, with Rooms' service", async () => {
    const summary = await cli("component", "rooms-report", "summary", "2027-01-01")
    expect(summary.output).toContain("seen 0 events")
    expect(summary.output).toContain("bookings on 2027-01-01: 0")
    expect(summary.code).toBe(0)
  }, 60_000)

  // As `audit seed --demo` adds it after core's demo data, which takes minutes to make.
  test("demo data is added with Rooms' service, by a runtime that runs no component", async () => {
    const runtime = ManagedRuntime.make(
      componentRuntimeLayer({ version: pkg.version, worker: false }).pipe(
        Layer.provide(
          Layer.merge(
            AuthProviders.layer({ recoveryMode: false }),
            providerHttpLayer({ allowPrivate: false }),
          ),
        ),
        Layer.provideMerge(makeInfrastructureLayer(server.db.config)),
        Layer.orDie,
      ),
    )
    try {
      await runtime.runPromise(
        Effect.gen(function* () {
          const rows = yield* (yield* ComponentStore).list()
          yield* (yield* ComponentRuntime).seed(
            rows.filter((row) => row.status === "enabled"),
            server.owner.userId,
          )
        }).pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: "test" })),
      )
    } finally {
      await runtime.dispose()
    }
    expect(
      await server.db.superuser.unsafe("select note from component_rooms_report.demo"),
    ).toEqual([{ note: "demo with 0 bookings" }])
  }, 60_000)
})

describe("what the scenario found", () => {
  let projectId: string
  let atlas: string
  let mia: { readonly id: string; readonly cookie: string }

  beforeAll(async () => {
    const added = await server.addMember("Mia")
    mia = { id: added.person.userId, cookie: added.cookie }
    projectId = (
      await json<{ id: string }>(await owner().post("/api/projects", { key: "FIX", name: "Fix" }))
    ).id
    atlas = (
      await json<{ id: string }>(
        await owner().post("/api/components/rooms/rooms", { projectId, title: "Atlas", seats: 12 }),
      )
    ).id
    await owner().post(`/api/components/rooms/rooms/${atlas}/access`, {
      userId: mia.id,
      role: "editor",
    })
  }, 60_000)

  test("an item made in host.transaction is found by its indexed text", async () => {
    const hits = await json<{ hits: ReadonlyArray<{ entityId: string }> }>(
      await owner().get("/api/search?q=seats"),
    )
    expect(hits.hits.map((hit) => hit.entityId)).toContain(atlas)
  })

  test("a booking a component made for a person is in that person's export", async () => {
    await assignRole(server, {
      roleId: "rooms:booker",
      userId: mia.id,
      projectId,
    })
    const booked = await as(server, mia.cookie).post(
      `/api/components/rooms/rooms/${atlas}/bookings`,
      {
        title: "Review",
        day: "2027-02-01",
      },
    )
    expect(booked.status).toBe(201)
    const { id } = await json<{ id: string }>(booked)
    const exported = await json<{ trail: ReadonlyArray<{ action: string; entityId: string }> }>(
      await as(server, mia.cookie).get("/api/me/export"),
    )
    expect(exported.trail).toContainEqual(
      expect.objectContaining({ action: "component.item.create", entityId: id }),
    )
  })

  test("a role on another project does not let a person book here", async () => {
    const other = await server.addMember("Olga")
    await owner().post(`/api/components/rooms/rooms/${atlas}/access`, {
      userId: other.person.userId,
      role: "editor",
    })
    const elsewhere = await json<{ id: string }>(
      await owner().post("/api/projects", { key: "ELS", name: "Elsewhere" }),
    )
    await assignRole(server, {
      roleId: "rooms:booker",
      userId: other.person.userId,
      projectId: elsewhere.id,
    })
    const response = await as(server, other.cookie).post(
      `/api/components/rooms/rooms/${atlas}/bookings`,
      { title: "Sneaky", day: "2027-02-02" },
    )
    expect(response.status).toBe(403)
  })
})
