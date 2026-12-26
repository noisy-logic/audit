/**
 * What an assistant written as a component needs of the public API, shown with Rooms: reading any
 * item's text as the system and answering each person from what they may read, hearing when items
 * are indexed and why, streaming an answer that ends with the person's access, reaching a model
 * server on an address the operator allowed, and editing as the assistant for a person.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { purgeSoftDeletedRows } from "@audit/application/admin/retention"
import { CurrentActor } from "@audit/domain/actor"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import { Effect } from "effect"
import {
  as,
  assignRole,
  eventually,
  json,
  lifecycle,
  ROOMS_DIR,
  startTestServer,
  type TestServer,
} from "./rooms-world.ts"

let server: TestServer
let model: Bun.Server<undefined>
let gus: { id: string; cookie: string }
let taskId: string
let bookingId: string

const owner = () => as(server, server.ownerCookie)

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

/** Durable delivery is asynchronous: what Rooms heard of `itemId`, once it heard `reason`. */
const heard = (itemId: string, reason: string) =>
  eventually(async () => {
    const rows = await json<ReadonlyArray<{ reason: string; item_type: string }>>(
      await owner().get(`/api/components/rooms/indexed?itemId=${itemId}`),
    )
    return rows.some((row) => row.reason === reason) ? rows : undefined
  })

beforeAll(async () => {
  // A model server on the local network the operator listed; `localhost` is not listed.
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/moved"
        ? Response.redirect("http://169.254.169.254/", 302)
        : new Response("the model says hi"),
  })
  server = await startTestServer({
    components: [ROOMS_DIR],
    privateHosts: [`rooms=127.0.0.1:${model.port}`],
  })
  const member = await server.addMember("Gus", "member")
  gus = { id: member.person.userId, cookie: member.cookie }
  const project = await json<{ id: string; defaultBoardId: string }>(
    await owner().post("/api/projects", { key: "ASK", name: "Ask" }),
  )
  taskId = (
    await json<{ id: string }>(
      await owner().post(`/api/boards/${project.defaultBoardId}/tasks`, {
        title: "Budget",
        description: doc("Quarterly budget review"),
      }),
    )
  ).id
  // Rooms are granted one by one: Gus may not read this one, nor its booking.
  const roomId = (
    await json<{ id: string }>(
      await owner().post("/api/components/rooms/rooms", {
        projectId: project.id,
        title: "Board room",
        seats: 8,
      }),
    )
  ).id
  bookingId = (
    await json<{ id: string }>(
      await owner().post(`/api/components/rooms/rooms/${roomId}/bookings`, {
        title: "Salary review",
        day: "2027-03-01",
      }),
    )
  ).id
}, 60_000)

afterAll(async () => {
  await server?.stop()
  model?.stop(true)
})

test("it reads any item's text as the system, and answers each person from what they may read", async () => {
  const ask = async (cookie: string, itemIds: ReadonlyArray<string>) =>
    json<{
      read: number
      answer: ReadonlyArray<{ id: string; text: string; replies: number }>
    }>(await as(server, cookie).post("/api/components/rooms/ask", { itemIds }))

  const forGus = await ask(gus.cookie, [taskId, bookingId])
  expect(forGus.read).toBe(2)
  expect(forGus.answer.map((item) => item.id)).toEqual([taskId])
  expect(forGus.answer[0]!.text).toContain("Quarterly budget review")
  expect((await ask(server.ownerCookie, [taskId, bookingId])).answer).toHaveLength(2)

  // A private channel's thread: read whole as the system, and Gus, not in it, gets nothing.
  const channelId = (
    await json<{ id: string }>(
      await owner().post("/api/chat/channels", { name: "secret", kind: "private" }),
    )
  ).id
  const rootId = (
    await json<{ id: string }>(
      await owner().post(`/api/chat/channels/${channelId}/messages`, { body: doc("Root") }),
    )
  ).id
  await owner().post(`/api/chat/channels/${channelId}/messages`, {
    body: doc("A reply"),
    threadRootId: rootId,
  })
  expect((await ask(gus.cookie, [rootId])).answer).toEqual([])
  expect((await ask(server.ownerCookie, [rootId])).answer).toEqual([
    { id: rootId, text: "Root", replies: 1 },
  ])
})

test("textFor answers only what the person may read, and nothing deleted", async () => {
  const askFor = async (cookie: string, itemIds: ReadonlyArray<string>) =>
    json<ReadonlyArray<{ id: string; text: string; replies: number }>>(
      await as(server, cookie).post("/api/components/rooms/ask-for", { itemIds }),
    )
  const trashed = (
    await json<{ id: string }>(
      await owner().post("/api/docs", { parentId: WORKSPACE_SPACE_ID, title: "Trashed" }),
    )
  ).id
  expect((await owner().post(`/api/docs/${trashed}/delete`, {})).ok).toBe(true)

  expect((await askFor(gus.cookie, [taskId, bookingId, trashed])).map((item) => item.id)).toEqual([
    taskId,
  ])
  expect(
    (await askFor(server.ownerCookie, [taskId, bookingId, trashed])).map((item) => item.id),
  ).toEqual(expect.arrayContaining([taskId, bookingId]))
  expect(await askFor(server.ownerCookie, [trashed])).toEqual([])
})

test("it hears what was indexed and why: an edit, then a restore", async () => {
  expect((await heard(taskId, "changed")).map((row) => row.item_type)).toContain("task")
  expect((await heard(bookingId, "changed")).map((row) => row.item_type)).toContain("rooms:booking")

  const docId = (
    await json<{ id: string }>(
      await owner().post("/api/docs", { parentId: WORKSPACE_SPACE_ID, title: "Minutes" }),
    )
  ).id
  expect((await owner().post(`/api/docs/${docId}/delete`, {})).ok).toBe(true)
  expect((await owner().post(`/api/docs/${docId}/restore`, {})).ok).toBe(true)
  expect((await heard(docId, "restored")).map((row) => row.reason)).toEqual(
    expect.arrayContaining(["changed", "restored"]),
  )
})

test("it hears what retention purged from the bin, even while it was stopped", async () => {
  const docId = (
    await json<{ id: string }>(
      await owner().post("/api/docs", { parentId: WORKSPACE_SPACE_ID, title: "Old notes" }),
    )
  ).id
  expect((await owner().post(`/api/docs/${docId}/delete`, {})).ok).toBe(true)
  await server.db.superuser`
    update entities set deleted_at = ${new Date(Date.now() - 400 * 86_400_000)} where id = ${docId}`

  expect((await lifecycle(server, "rooms", "disable")).status).toBe(200)
  const purged = await server.db.runtime.runPromise(
    purgeSoftDeletedRows
      .execute({})
      .pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: "test" })),
  )
  expect(purged.purged).toBeGreaterThan(0)
  expect((await lifecycle(server, "rooms", "enable")).status).toBe(200)

  expect((await heard(docId, "purged")).map((row) => row.item_type)).toContain("doc")
}, 60_000)

test("a streamed answer ends as soon as the person's rights change", async () => {
  const response = await as(server, gus.cookie).get("/api/components/rooms/stream")
  expect(response.headers.get("content-type")).toBe("text/event-stream")
  const reader = response.body!.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("token 1")

  await assignRole(server, { roleId: "rooms:booker", userId: gus.id })
  const started = Date.now()
  let tokens = 1
  while (!(await reader.read()).done) tokens += 1
  // It would run 30 s; it ended within moments, far from its last token.
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(tokens).toBeLessThan(600)
})

test("it reaches a private host the operator listed, and nothing else", async () => {
  const fetchVia = async (url: string) =>
    json<{ status?: number; body?: string; error?: string }>(
      await owner().post("/api/components/rooms/fetch", { url }),
    )
  const listed = `http://127.0.0.1:${model.port}`
  expect(await fetchVia(`${listed}/`)).toEqual({ status: 200, body: "the model says hi" })
  // A redirect comes back unfollowed: the next hop would be another call, checked again.
  expect((await fetchVia(`${listed}/moved`)).status).toBe(302)
  expect(await fetchVia(`http://localhost:${model.port}/`)).toEqual({ error: "refused" })
  // Listed for one port only: the host's other services stay out of reach.
  expect(await fetchVia(`http://127.0.0.1:${new URL(server.origin).port}/`)).toEqual({
    error: "refused",
  })
  expect(await fetchVia(`https://localhost:${model.port}/`)).toEqual({ error: "not_public" })
  expect(await fetchVia("https://169.254.169.254/")).toEqual({ error: "not_public" })
})

test("an edit by the assistant for a person shows as the AI's, on their behalf", async () => {
  const response = await owner().post(`/api/components/rooms/bookings/${bookingId}/assist`, {
    title: "Salary review (moved)",
  })
  expect(response.status).toBe(200)
  const trail = await json<{
    events: ReadonlyArray<{ actorType: string; onBehalfOf: string | null; action: string }>
  }>(await owner().get(`/api/trail?entityId=${bookingId}`))
  const edit = trail.events.find((entry) => entry.action === "component.item.update")
  expect(edit).toMatchObject({ actorType: "ai", onBehalfOf: server.owner.userId })
})

test("scan pages through every live item by id, deleted ones left out", async () => {
  const scanned = async (after: string | null, limit: number) =>
    json<ReadonlyArray<{ id: string; type: string }>>(
      await owner().get(
        `/api/components/rooms/scan?limit=${limit}${after === null ? "" : `&after=${after}`}`,
      ),
    )
  const binned = (
    await json<{ id: string }>(
      await owner().post("/api/docs", { parentId: WORKSPACE_SPACE_ID, title: "Binned for scan" }),
    )
  ).id
  expect((await owner().post(`/api/docs/${binned}/delete`, {})).ok).toBe(true)
  const all: Array<{ id: string; type: string }> = []
  let after: string | null = null
  for (;;) {
    const page = await scanned(after, 2)
    all.push(...page)
    if (page.length < 2) break
    after = page.at(-1)!.id
  }
  const ids = all.map((item) => item.id)
  expect(ids).toEqual(ids.toSorted())
  expect(all).toContainEqual({ id: taskId, type: "task" })
  // Rooms' own items are there too, under their component's type.
  expect(all).toContainEqual({ id: bookingId, type: "rooms:booking" })
  expect(ids).not.toContain(binned)
  expect((await owner().get("/api/components/rooms/scan?limit=5000")).status).toBe(500)
})
