/**
 * Rooms and Rooms report, two components written only against `@audit/component-sdk`, through the
 * HTTP API as the people of one workspace: the owner, an admin, a member granted a room, a member
 * who is not, a guest with a viewer grant, and a member who is deactivated. What each sees in the
 * component's lists, in links, backlinks, search, quick search, the inbox, live updates, their
 * export and an item's history; then the nightly job acting for a person who loses the grant, the
 * role, is deactivated and finally revokes the delegation.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import {
  as,
  eventually,
  json,
  REPORT_DIR,
  type Requests,
  ROOMS_DIR,
  startTestServer,
  subscribe,
  type TestServer,
  assignRole,
} from "./rooms-world.ts"

let server: TestServer

interface Someone {
  readonly id: string
  readonly email: string
  cookie: string
  readonly api: () => Requests
}

const people: Record<"owner" | "admin" | "mia" | "sam" | "gus" | "lee", Someone> = {} as never

const someone = (id: string, email: string, cookie: string): Someone => {
  const person: Someone = { id, email, cookie, api: () => as(server, person.cookie) }
  return person
}

const doc = (...content: ReadonlyArray<Record<string, unknown>>) => ({
  type: "doc",
  content: [{ type: "paragraph", content }],
})

const DAY = "2027-01-04"

const rooms = async (person: Someone) =>
  (
    await json<ReadonlyArray<{ title: string }>>(
      await person.api().get("/api/components/rooms/rooms"),
    )
  ).map((room) => room.title)

const backlinks = async (person: Someone, id: string) => {
  const response = await person.api().get(`/api/entities/${id}/backlinks`)
  return response.status === 200
    ? (await json<ReadonlyArray<{ items: ReadonlyArray<{ sourceId: string }> }>>(response)).flatMap(
        (group) => group.items.map((link) => link.sourceId),
      )
    : response.status
}

const inbox = async (person: Someone) =>
  (
    await json<ReadonlyArray<{ kind: string; entityId: string; payload: { title?: string } }>>(
      await person.api().get("/api/notifications"),
    )
  ).filter((item) => item.kind === "rooms:booked")

const exported = async (person: Someone) =>
  JSON.stringify(await json(await person.api().get("/api/me/export")))

beforeAll(async () => {
  server = await startTestServer({ components: [ROOMS_DIR, REPORT_DIR] })
  people.owner = someone(server.owner.userId, server.owner.email, server.ownerCookie)
  for (const [key, name, role] of [
    ["admin", "Ada", "admin"],
    ["mia", "Mia", "member"],
    ["sam", "Sam", "member"],
    ["gus", "Gus", "guest"],
    ["lee", "Lee", "member"],
  ] as const) {
    const added = await server.addMember(name, role)
    people[key] = someone(added.person.userId, added.person.email, added.cookie)
  }
}, 120_000)

afterAll(async () => {
  await server?.stop()
})

test("each person sees what they may of rooms, bookings and the report", async () => {
  const { owner, admin, mia, sam, gus, lee } = people
  const project = await json<{ id: string }>(
    await owner.api().post("/api/projects", { key: "OPS", name: "Operations" }),
  )
  const channel = await json<{ id: string }>(
    await owner.api().post("/api/chat/channels", { name: "rooms", kind: "public" }),
  )
  for (const person of [mia, sam, lee]) {
    expect((await person.api().post(`/api/chat/channels/${channel.id}/join`)).ok).toBe(true)
  }

  // Managing rooms needs rooms:manage: the owner and admins have it by default, members not.
  const createRoom = (person: Someone, title: string) =>
    person.api().post("/api/components/rooms/rooms", { projectId: project.id, title, seats: 8 })
  const atlas = (await json<{ id: string }>(await createRoom(owner, "Atlas"))).id
  const borealis = (await json<{ id: string }>(await createRoom(admin, "Borealis"))).id
  expect((await createRoom(mia, "Mine")).status).toBe(403)

  const access = (roomId: string, userId: string, role: string | null) =>
    owner.api().post(`/api/components/rooms/rooms/${roomId}/access`, { userId, role })
  expect((await access(atlas, mia.id, "editor")).ok).toBe(true)
  expect((await access(atlas, lee.id, "editor")).ok).toBe(true)
  expect((await access(atlas, gus.id, "viewer")).ok).toBe(true)

  const assign = (userId: string) =>
    assignRole(server, { roleId: "rooms:booker", userId, projectId: project.id })
  let miaBooker = await assign(mia.id)
  await assign(lee.id)

  // The report posts each booking to the channel, as the owner who set it up.
  expect(
    (await owner.api().post("/api/components/rooms-report/target", { channelId: channel.id }))
      .status,
  ).toBe(201)

  const live = {
    mia: await subscribe(server, mia.cookie),
    sam: await subscribe(server, sam.cookie),
  }
  const book = (person: Someone, roomId: string, title: string) =>
    person.api().post(`/api/components/rooms/rooms/${roomId}/bookings`, { title, day: DAY })
  const standup = await book(mia, atlas, "Standup")
  expect(standup.status).toBe(201)
  const booking = (await json<{ id: string }>(standup)).id
  // Sam cannot see Atlas; Gus sees it but may not book; Lee may.
  expect((await book(sam, atlas, "Mine")).status).toBe(404)
  expect((await book(gus, atlas, "Mine")).status).toBe(403)
  expect((await book(lee, atlas, "Retro")).status).toBe(201)

  // Lists.
  expect(await rooms(owner)).toEqual(["Atlas", "Borealis"])
  expect(await rooms(admin)).toEqual(["Atlas", "Borealis"])
  expect(await rooms(mia)).toEqual(["Atlas"])
  expect(await rooms(sam)).toEqual([])
  expect(await rooms(gus)).toEqual(["Atlas"])
  expect(
    (
      await json<ReadonlyArray<{ title: string }>>(
        await gus.api().get(`/api/components/rooms/rooms/${atlas}/bookings`),
      )
    ).map((item) => item.title),
  ).toEqual(["Retro", "Standup"])
  expect((await sam.api().get(`/api/components/rooms/rooms/${borealis}/bookings`)).status).toBe(404)

  // A message linking the room and the booking, rewritten by Rooms' hook: the links survive.
  const posted = await mia.api().post(`/api/chat/channels/${channel.id}/messages`, {
    body: doc(
      { type: "text", text: "Standup is in " },
      { type: "wikilink", attrs: { targetType: "rooms:room", targetId: atlas, title: "Atlas" } },
      { type: "text", text: " (booked) " },
      {
        type: "wikilink",
        attrs: { targetType: "rooms:booking", targetId: booking, title: "Standup" },
      },
    ),
  })
  expect(posted.ok).toBe(true)
  const message = await json<{ id: string; body: unknown }>(posted)
  expect(JSON.stringify(message.body)).toContain("(booked in Rooms)")
  expect(JSON.stringify(message.body)).toContain(atlas)

  const resolve = async (person: Someone) =>
    json<
      Record<
        string,
        { id: string; title?: string; href?: string; restricted: boolean; deleted: boolean }
      >
    >(await person.api().post("/api/entities/resolve", { ids: [atlas, booking] }))
  expect((await resolve(mia))[atlas]).toMatchObject({
    title: "Atlas",
    href: `/x/rooms/rooms/${atlas}`,
    restricted: false,
  })
  expect((await resolve(gus))[booking]).toMatchObject({ title: "Standup", restricted: false })
  expect(await resolve(sam)).toEqual({
    [atlas]: { id: atlas, restricted: true, deleted: false },
    [booking]: { id: booking, restricted: true, deleted: false },
  })

  expect(await backlinks(mia, atlas)).toEqual([message.id])
  expect(await backlinks(mia, booking)).toEqual([message.id])
  expect(await backlinks(sam, atlas)).toEqual([])

  // Search and quick search: bookings come first (Rooms' transformer); Sam finds none of it.
  const search = async (person: Someone, q: string) =>
    (
      await json<{ hits: ReadonlyArray<{ entityId: string; title: string; url: string }> }>(
        await person.api().get(`/api/search?q=${encodeURIComponent(q)}`),
      )
    ).hits.filter(
      (hit) => hit.entityId === atlas || hit.entityId === booking || hit.entityId === message.id,
    )
  await eventually(async () => ((await search(mia, "Standup")).length > 1 ? true : undefined))
  expect(await search(mia, "Standup")).toEqual([
    expect.objectContaining({
      entityId: booking,
      title: "Standup",
      url: `/x/rooms/bookings/${booking}`,
    }),
    expect.objectContaining({ entityId: message.id }),
  ])
  expect(await search(gus, "seats")).toEqual([expect.objectContaining({ entityId: atlas })])
  expect(await search(sam, "Standup")).toEqual([expect.objectContaining({ entityId: message.id })])
  expect(await search(sam, "Atlas")).toEqual([])
  const quick = async (person: Someone, q: string) =>
    (
      await json<ReadonlyArray<{ entityId: string; title: string }>>(
        await person.api().get(`/api/search/quick?q=${encodeURIComponent(q)}`),
      )
    ).filter((hit) => hit.entityId === atlas)
  expect(await quick(mia, "Atlas")).toEqual([
    expect.objectContaining({ entityId: atlas, title: "Atlas" }),
  ])
  expect(await quick(sam, "Atlas")).toEqual([])

  // Inbox: the room's creator hears of each booking, nobody else.
  expect((await inbox(owner)).map((item) => item.payload.title).toSorted()).toEqual([
    "Atlas booked: Retro",
    "Atlas booked: Standup",
  ])
  expect((await inbox(owner)).map((item) => item.entityId)).toContain(booking)
  expect(await inbox(mia)).toEqual([])
  expect(await inbox(sam)).toEqual([])

  // Live updates reach the room's readers only.
  await eventually(async () => live.mia.events.find((event) => event._tag === "ComponentRealtime"))
  // Not receiving has no signal to await; Mia already got it, so a short wait suffices.
  await Bun.sleep(200)
  expect(live.sam.events.some((event) => event._tag === "ComponentRealtime")).toBe(false)
  live.mia.close()
  live.sam.close()

  // Export: Mia's message and the history of her booking; nothing of it in Sam's.
  expect(await exported(mia)).toContain("(booked in Rooms)")
  expect(await exported(mia)).toContain(booking)
  expect(await exported(sam)).not.toContain(booking)

  // History: the booking's entries, for those who may read the audit log.
  const history = async (person: Someone) => {
    const response = await person.api().get(`/api/trail?entityId=${booking}`)
    return response.status === 200
      ? (await json<{ events: ReadonlyArray<{ action: string }> }>(response)).events.map(
          (event) => event.action,
        )
      : response.status
  }
  expect(await history(owner)).toContain("component.item.create")
  expect(await history(sam)).toBe(403)

  // The report saw both bookings, posted them, and saw the core event it subscribed to.
  const boards = await json<ReadonlyArray<{ id: string }>>(
    await owner.api().get(`/api/projects/${project.id}/boards`),
  )
  const task = await owner.api().post(`/api/boards/${boards[0]!.id}/tasks`, { title: "Clean up" })
  expect(task.ok).toBe(true)
  const refused = await owner.api().post(`/api/boards/${boards[0]!.id}/tasks`, {
    title: "Book room Atlas for Friday",
  })
  expect(refused.status).toBe(422)
  expect(await refused.text()).toContain("Book rooms in Rooms, not as tasks")
  const seen = await eventually(async () => {
    const rows = await json<ReadonlyArray<{ type: string; title: string | null }>>(
      await owner.api().get("/api/components/rooms-report/seen"),
    )
    return rows.length >= 3 ? rows : undefined
  })
  expect(seen.map((row) => [row.type, row.title])).toEqual([
    ["rooms:booked", "Retro"],
    ["rooms:booked", "Standup"],
    ["TaskChanged", null],
  ])
  const texts = await eventually(async () => {
    const page = await json<{ messages: ReadonlyArray<{ bodyText?: string; body: unknown }> }>(
      await sam.api().get(`/api/chat/channels/${channel.id}/messages`),
    )
    const found = page.messages
      .map((item) => JSON.stringify(item.body))
      .filter((text) => text.includes("Booked: "))
    return found.length === 2 ? found : undefined
  })
  // The count is read when the event is handled: Standup's may come before Retro was booked.
  expect(texts.join()).toContain(`Booked: Standup on ${DAY} (`)
  expect(texts.join()).toContain(`Booked: Retro on ${DAY} (2 that day)`)

  // A deactivated member reaches nothing.
  expect((await owner.api().post(`/api/members/${lee.id}/deactivate`)).ok).toBe(true)
  expect((await lee.api().get("/api/components/rooms/rooms")).status).toBe(401)
  expect((await lee.api().post("/api/entities/resolve", { ids: [atlas] })).status).toBe(401)

  // The nightly job books for Mia, as Mia, through her delegation.
  const standing = await json<{ delegationId: string }>(
    await mia.api().post(`/api/components/rooms/rooms/${atlas}/standing`),
  )
  const nightly = async () => {
    const before = (
      await json<ReadonlyArray<unknown>>(await owner.api().get("/api/components/rooms/nightly"))
    ).length
    expect((await owner.api().post("/api/components/rooms/nightly")).status).toBe(202)
    const runs = await eventually(async () => {
      const rows = await json<ReadonlyArray<{ outcome: string }>>(
        await owner.api().get("/api/components/rooms/nightly"),
      )
      return rows.length > before ? rows : undefined
    })
    return runs.at(-1)!.outcome
  }
  expect(await nightly()).toBe("booked")

  expect((await access(atlas, mia.id, null)).ok).toBe(true)
  expect(await nightly()).toBe("refused: cannot see the room")
  expect((await access(atlas, mia.id, "editor")).ok).toBe(true)

  const taken = await server.fetch(
    "DELETE",
    `/api/role-assignments/${miaBooker.id}`,
    server.ownerCookie,
    undefined,
    await server.proof(server.ownerCookie, "roles.manage"),
  )
  expect(taken.ok).toBe(true)
  expect(await nightly()).toBe("refused: no rooms:book")
  miaBooker = await assign(mia.id)
  expect(await nightly()).toBe("booked")

  expect((await owner.api().post(`/api/members/${mia.id}/deactivate`)).ok).toBe(true)
  expect(await nightly()).toBe("delegation: The person is no longer an active member")
  expect((await owner.api().post(`/api/members/${mia.id}/reactivate`)).ok).toBe(true)
  mia.cookie = await server.signIn(mia.email)

  const delegations = await json<ReadonlyArray<{ id: string; componentId: string }>>(
    await mia.api().get("/api/delegations"),
  )
  expect(delegations).toEqual([
    expect.objectContaining({ id: standing.delegationId, componentId: "rooms" }),
  ])
  expect((await sam.api().post(`/api/delegations/${standing.delegationId}/revoke`)).status).toBe(
    422,
  )
  expect((await mia.api().post(`/api/delegations/${standing.delegationId}/revoke`)).status).toBe(
    200,
  )
  expect(await nightly()).toBe("delegation: The delegation was revoked")
}, 240_000)

test("a room's share address is a card for who may read the room, at the address the workspace sets", async () => {
  const { owner, admin, sam, gus } = people
  const project = await json<{ id: string }>(
    await owner.api().post("/api/projects", { key: "LNK", name: "Links" }),
  )
  const room = (
    await json<{ id: string }>(
      await owner
        .api()
        .post("/api/components/rooms/rooms", { projectId: project.id, title: "Cosmos", seats: 4 }),
    )
  ).id
  expect(
    (
      await owner
        .api()
        .post(`/api/components/rooms/rooms/${room}/access`, { userId: gus.id, role: "viewer" })
    ).ok,
  ).toBe(true)
  const channel = await json<{ id: string }>(
    await owner.api().post("/api/chat/channels", { name: "shared", kind: "public" }),
  )
  const address = `https://rooms.example/r/${room}`
  await json(
    await owner.api().post(`/api/chat/channels/${channel.id}/messages`, {
      body: doc({ type: "text", text: `Meet in ${address}` }),
    }),
  )
  const key = `rooms:room:${room}`
  const card = async (person: Someone) =>
    (
      await json<Record<string, { state: string; card?: { title: string; url: string } }>>(
        await person.api().post("/api/links/resolve", { keys: [key] }),
      )
    )[key]
  expect(await card(owner)).toMatchObject({
    state: "visible",
    card: { title: "Cosmos", url: address },
  })
  // Gus, a guest, cannot read the public channel the address is written in: there the key is
  // hidden for him, while the address he writes himself shows the room he may read.
  expect(await card(gus)).toEqual({ state: "hidden" })
  expect(
    await json<ReadonlyArray<unknown>>(
      await gus.api().post("/api/links/preview", { addresses: [address] }),
    ),
  ).toMatchObject([{ key, view: { state: "visible", card: { title: "Cosmos" } } }])
  expect(await card(sam)).toEqual({ state: "hidden" })
  // Backlinks name the message to everyone who may read it, whether or not they see the room.
  const named = async (person: Someone) =>
    (
      await json<ReadonlyArray<{ items: ReadonlyArray<unknown> }>>(
        await person.api().get(`/api/links/backlinks?key=${encodeURIComponent(key)}`),
      )
    ).flatMap((group) => group.items).length
  expect(await named(sam)).toBe(1)

  // Admins set the share address; a member may not even read it.
  const settings = "/api/component-settings/rooms/workspace"
  expect((await sam.api().get(settings)).status).toBe(403)
  expect(
    (await admin.api().put(settings, { values: { share_host: "https://meet.example" } })).ok,
  ).toBe(true)
  expect(
    await eventually(async () => {
      const shown = await card(owner)
      return shown?.card?.url.startsWith("https://meet.example/r/") === true ? shown : undefined
    }),
  ).toMatchObject({ card: { url: `https://meet.example/r/${room}` } })
})

test("a person's bookings are in their export and go when they are deleted", async () => {
  const { owner, admin } = people
  const project = await json<{ id: string }>(
    await owner.api().post("/api/projects", { key: "EXP", name: "Export" }),
  )
  const room = (
    await json<{ id: string }>(
      await admin
        .api()
        .post("/api/components/rooms/rooms", { projectId: project.id, title: "Delta", seats: 2 }),
    )
  ).id
  expect(
    (
      await admin
        .api()
        .post(`/api/components/rooms/rooms/${room}/bookings`, { title: "Review", day: DAY })
    ).status,
  ).toBe(201)
  const own = await json<{
    components: ReadonlyArray<{
      componentId: string
      tables: Record<string, ReadonlyArray<{ booked_by: string; title: string }>>
    }>
  }>(await admin.api().get("/api/me/export"))
  const rows = own.components.find((entry) => entry.componentId === "rooms")?.tables.bookings ?? []
  expect(rows.map((row) => [row.title, row.booked_by])).toEqual([["Review", admin.id]])
  expect((await owner.api().delete(`/api/members/${admin.id}`)).ok).toBe(true)
  expect(
    await server.db.superuser.unsafe(
      `select title from component_rooms.bookings where booked_by = '${admin.id}'`,
    ),
  ).toHaveLength(0)
})
