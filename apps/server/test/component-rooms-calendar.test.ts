/**
 * What a calendar written as a component needs of the public API, shown with Rooms' repeating
 * bookings: an item's rich text giving its references, a series named by `[[Title]]`, a dated
 * route, retention keeping a series with its occurrences, one transaction over core and its own
 * tables (items, grants, history, references), and its own lists paged by what a person may read.
 * The owner books (granting needs the manager role on the series, which its creator has); the guest
 * granted one series reads only that one.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { purgeSoftDeletedRows } from "@audit/application/admin/retention"
import { CurrentActor } from "@audit/domain/actor"
import { Effect } from "effect"
import { as, json, ROOMS_DIR, startTestServer, type TestServer } from "./rooms-world.ts"

let server: TestServer
let gus: { id: string; cookie: string }
let projectId: string
let roomId: string
let taskId: string

const DAY = "2027-02-01"

const owner = () => as(server, server.ownerCookie)

/** A note mentioning the task, as the web editor writes it. */
const note = () => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Agenda: " },
        { type: "wikilink", attrs: { targetType: "task", targetId: taskId, title: "Plan" } },
      ],
    },
  ],
})

const series = (cookie: string, title: string, fail = false) =>
  as(server, cookie).post(`/api/components/rooms/rooms/${roomId}/series`, {
    title,
    day: DAY,
    note: note(),
    guestId: gus.id,
    fail,
  })

const backlinkSources = async (cookie: string, id: string) =>
  (
    await json<ReadonlyArray<{ items: ReadonlyArray<{ sourceId: string }> }>>(
      await as(server, cookie).get(`/api/entities/${id}/backlinks`),
    )
  ).flatMap((group) => group.items.map((link) => link.sourceId))

const entityCount = async (title: string) =>
  Number(
    (
      await server.db.superuser<Array<{ n: number }>>`
        select count(*)::int as n from entities where title = ${title}`
    )[0]!.n,
  )

beforeAll(async () => {
  server = await startTestServer({ components: [ROOMS_DIR] })
  const guest = await server.addMember("Gus", "guest")
  gus = { id: guest.person.userId, cookie: guest.cookie }
  const project = await json<{ id: string; defaultBoardId: string }>(
    await owner().post("/api/projects", { key: "CAL", name: "Cal" }),
  )
  projectId = project.id
  roomId = (
    await json<{ id: string }>(
      await owner().post("/api/components/rooms/rooms", { projectId, title: "Atlas", seats: 6 }),
    )
  ).id
  taskId = (
    await json<{ id: string }>(
      await owner().post(`/api/boards/${project.defaultBoardId}/tasks`, { title: "Plan" }),
    )
  ).id
}, 120_000)

afterAll(async () => {
  await server?.stop()
})

test("a series, its occurrence, a grant, history and references commit as one, or not at all", async () => {
  expect((await series(server.ownerCookie, "Doomed", true)).status).toBe(409)
  expect(await entityCount("Doomed")).toBe(0)

  const created = await json<{ series: string; occurrence: string }>(
    await series(server.ownerCookie, "Weekly sync"),
  )
  // The note's link to the task is the series' reference: the task shows it among its backlinks.
  expect(await backlinkSources(server.ownerCookie, taskId)).toContain(created.series)
  // The guest was granted the series alone, in the same transaction.
  const gusSees = await json<ReadonlyArray<{ id: string }>>(
    await as(server, gus.cookie).get("/api/components/rooms/bookings"),
  )
  expect(gusSees.map((row) => row.id)).toEqual([created.series])
  const history = await server.db.superuser<Array<{ action: string }>>`
    select action from trail_events where entity_id = ${created.series} order by seq`
  expect(history.map((row) => row.action)).toContain("component.rooms.booking.series_created")
})

test("a plain [[Title]] no doc answers names the series, and links to it show its day", async () => {
  const imported = await json<{ id?: string; docId?: string }>(
    await owner().post("/api/docs/import", {
      parentId: projectId,
      title: "Minutes",
      markdown: "Next: [[Weekly sync]]\n",
    }),
  )
  const docId = imported.id ?? imported.docId!
  const [seriesId] = (
    await server.db.superuser<Array<{ id: string }>>`
      select id from entities where title = 'Weekly sync' and type = 'rooms:booking'
      order by created_at limit 1`
  ).map((row) => row.id)
  expect(await backlinkSources(server.ownerCookie, seriesId!)).toContain(docId)
  const resolved = await json<Record<string, { startsAt?: string }>>(
    await owner().post("/api/entities/resolve", { ids: [seriesId] }),
  )
  expect(resolved[seriesId!]?.startsAt?.slice(0, 10)).toBe(DAY)
})

test("its own list pages by key over what the person may read", async () => {
  for (const title of ["Page A", "Page B", "Page C"]) {
    expect((await series(server.ownerCookie, title)).status).toBe(201)
  }
  const all = await json<ReadonlyArray<{ id: string }>>(
    await owner().get("/api/components/rooms/bookings?limit=100"),
  )
  const first = await json<ReadonlyArray<{ id: string }>>(
    await owner().get("/api/components/rooms/bookings?limit=3"),
  )
  const rest = await json<ReadonlyArray<{ id: string }>>(
    await owner().get(`/api/components/rooms/bookings?limit=100&after=${first.at(-1)!.id}`),
  )
  expect([...first, ...rest].map((row) => row.id)).toEqual(all.map((row) => row.id))
  expect(all.length).toBeGreaterThan(3)
})

test("retention keeps a series while an occurrence is live, then purges both", async () => {
  const created = await json<{ series: string; occurrence: string }>(
    await series(server.ownerCookie, "Old sync"),
  )
  const purge = () =>
    server.db.runtime.runPromise(
      purgeSoftDeletedRows
        .execute({})
        .pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: "test" })),
    )
  const longAgo = new Date(Date.now() - 400 * 86_400_000)
  await server.db.superuser`
    update entities set deleted_at = ${longAgo} where id = ${created.series}`
  await purge()
  expect(await entityCount("Old sync")).toBe(2)
  await server.db.superuser`
    update entities set deleted_at = ${longAgo} where id = ${created.occurrence}`
  await purge()
  expect(await entityCount("Old sync")).toBe(0)
})
