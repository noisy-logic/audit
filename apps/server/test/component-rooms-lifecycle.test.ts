/**
 * Rooms' lifecycle while Rooms report, which requires its service, keeps running: disabling and
 * enabling Rooms, an update that widens an assigned role, an update whose migration fails, one
 * whose activation fails, uninstalling, reinstalling and purging. After each step: whether the
 * report runs or is blocked and says why, and what a member still sees of Rooms' items.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  as,
  componentOf,
  installOk,
  json,
  lifecycle,
  removeVariants,
  REPORT_DIR,
  ROOMS_DIR,
  startTestServer,
  type TestServer,
  variant,
  assignRole,
} from "./rooms-world.ts"

let server: TestServer
let mia: { readonly id: string; readonly cookie: string }
let projectId: string
let atlas: string

const owner = () => as(server, server.ownerCookie)
const member = () => as(server, mia.cookie)

const reportStatus = async () => {
  const report = await componentOf(server, "rooms-report")
  return { status: report?.status, active: report?.active, lastError: report?.lastError ?? null }
}

/** What the member sees of Atlas: in Rooms' own list, as a link, and in search. */
const sightOfAtlas = async () => {
  const list = await member().get("/api/components/rooms/rooms")
  const resolved = await json<Record<string, { title?: string; restricted: boolean }>>(
    await member().post("/api/entities/resolve", { ids: [atlas] }),
  )
  const search = await json<{ hits: ReadonlyArray<{ entityId: string }> }>(
    await member().get("/api/search?q=Atlas"),
  )
  return {
    list: list.status === 200 ? (await json<ReadonlyArray<{ title: string }>>(list)).length : 0,
    link: resolved[atlas]?.title ?? null,
    search: search.hits.some((hit) => hit.entityId === atlas),
  }
}

const running = { status: "enabled", active: true, lastError: null }
const blocked = {
  status: "blocked",
  active: false,
  lastError: "It requires rooms.availability ^1.0.0, which rooms provides but is not running",
}

beforeAll(async () => {
  server = await startTestServer({ components: [ROOMS_DIR, REPORT_DIR] })
  const added = await server.addMember("Mia")
  mia = { id: added.person.userId, cookie: added.cookie }
  projectId = (
    await json<{ id: string }>(
      await owner().post("/api/projects", { key: "OPS", name: "Operations" }),
    )
  ).id
  atlas = (
    await json<{ id: string }>(
      await owner().post("/api/components/rooms/rooms", { projectId, title: "Atlas", seats: 4 }),
    )
  ).id
  await owner().post(`/api/components/rooms/rooms/${atlas}/access`, {
    userId: mia.id,
    role: "editor",
  })
}, 120_000)

afterAll(async () => {
  await server?.stop()
  await removeVariants()
})

test("disabling Rooms blocks the report, saying why; enabling it brings the report back", async () => {
  expect(await reportStatus()).toEqual(running)
  expect((await lifecycle(server, "rooms", "disable")).status).toBe(200)
  expect(await reportStatus()).toEqual(blocked)
  expect((await owner().get("/api/components/rooms-report/today?day=2027-01-01")).status).toBe(404)
  expect(await sightOfAtlas()).toEqual({ list: 0, link: null, search: false })

  expect((await lifecycle(server, "rooms", "enable")).status).toBe(200)
  expect(await reportStatus()).toEqual(running)
  expect(
    await (await owner().get("/api/components/rooms-report/today?day=2027-01-01")).json(),
  ).toEqual({ bookings: 0 })
  expect(await sightOfAtlas()).toEqual({ list: 1, link: "Atlas", search: true })
}, 60_000)

test("an update that adds a permission to an assigned role waits for the owner", async () => {
  await assignRole(server, { roleId: "rooms:booker", userId: mia.id, projectId })
  const held = async () =>
    JSON.stringify(await json(await owner().get(`/api/members/${mia.id}/permissions`)))
  expect(await held()).toContain("rooms:book")

  await installOk(
    server,
    await variant(ROOMS_DIR, {
      version: "1.1.0",
      manifest: (manifest) => {
        const contributes = manifest.contributes as Record<string, ReadonlyArray<object>>
        return {
          ...manifest,
          contributes: {
            ...contributes,
            permissions: [
              ...contributes.permissions!,
              {
                name: "cancel",
                scope: "project",
                grantable: true,
                defaultRoles: ["owner", "admin"],
                title: "Cancel bookings",
              },
            ],
            roles: [{ name: "booker", title: "Booker", permissions: ["book", "cancel"] }],
          },
        }
      },
    }),
  )
  expect(await reportStatus()).toEqual(running)
  const roles = await json<ReadonlyArray<{ id: string; pendingPermissions: unknown }>>(
    await owner().get("/api/roles"),
  )
  expect(roles.find((role) => role.id === "rooms:booker")?.pendingPermissions).toEqual([
    "rooms:book",
    "rooms:cancel",
  ])
  expect(await held()).not.toContain("rooms:cancel")
  expect(
    (
      await server.fetch(
        "POST",
        "/api/roles/rooms:booker/confirm",
        server.ownerCookie,
        undefined,
        await server.proof(server.ownerCookie, "roles.manage"),
      )
    ).ok,
  ).toBe(true)
  expect(await held()).toContain("rooms:cancel")
}, 60_000)

test("an update whose migration fails leaves the old version running", async () => {
  const response = await server.install(
    await variant(ROOMS_DIR, {
      version: "1.2.0",
      files: { "migrations/0002_floor.sql": "alter table nowhere add column floor int;" },
    }),
  )
  expect(response.status).toBe(422)
  expect(await response.text()).toContain("failed in its migrations")
  expect(await componentOf(server, "rooms")).toMatchObject({
    version: "1.1.0",
    status: "enabled",
    active: true,
  })
  expect(await reportStatus()).toEqual(running)
}, 60_000)

test("an update whose activation fails disables Rooms and blocks the report until fixed", async () => {
  const migration = { "migrations/0002_floor.sql": "alter table rooms add column floor int;" }
  const response = await server.install(
    await variant(ROOMS_DIR, {
      version: "1.3.0",
      files: {
        ...migration,
        "src/server.ts": `import rooms from "./rooms.ts"
export default { ...rooms, activate: async () => { throw new Error("rooms 1.3.0 cannot start") } }
`,
      },
    }),
  )
  expect(response.status).toBe(422)
  expect(await componentOf(server, "rooms")).toMatchObject({
    version: "1.3.0",
    status: "disabled",
    active: false,
    lastError: expect.stringContaining("rooms 1.3.0 cannot start"),
  })
  expect(await reportStatus()).toEqual(blocked)

  await installOk(server, await variant(ROOMS_DIR, { version: "1.4.0", files: migration }))
  expect(await reportStatus()).toEqual(running)
  expect(await sightOfAtlas()).toEqual({ list: 1, link: "Atlas", search: true })
}, 60_000)

test("uninstalling hides Rooms' items, reinstalling brings them back, purging deletes them", async () => {
  const atLatest = await variant(ROOMS_DIR, {
    version: "1.4.0",
    files: { "migrations/0002_floor.sql": "alter table rooms add column floor int;" },
  })
  expect((await lifecycle(server, "rooms", "uninstall")).status).toBe(200)
  expect(await reportStatus()).toEqual({
    ...blocked,
    lastError: "It requires rooms.availability ^1.0.0, which no running component provides",
  })
  expect(await sightOfAtlas()).toEqual({ list: 0, link: null, search: false })

  await installOk(server, atLatest)
  expect(await reportStatus()).toEqual(running)
  expect(await sightOfAtlas()).toEqual({ list: 1, link: "Atlas", search: true })

  expect((await lifecycle(server, "rooms", "uninstall")).status).toBe(200)
  expect((await lifecycle(server, "rooms", "purge", { confirm: "rooms" })).ok).toBe(true)
  expect(
    await server.db.superuser.unsafe(
      "select 1 from information_schema.schemata where schema_name = 'component_rooms'",
    ),
  ).toEqual([])
  expect(
    await server.db.superuser.unsafe("select id from public.entities where type like 'rooms:%'"),
  ).toEqual([])
  expect((await reportStatus()).status).toBe("blocked")
}, 60_000)
