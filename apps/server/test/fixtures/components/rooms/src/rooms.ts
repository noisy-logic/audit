/**
 * Rooms: meeting rooms (`rooms:room`, a container people are granted) and bookings in them
 * (`rooms:booking`). Written only against `@audit/component-sdk`, as an author outside the
 * repository would: managing rooms needs `rooms:manage`, booking needs `rooms:book` on the room's
 * project (the `booker` role gives it per project) and a role on the room itself.
 *
 * It offers `rooms.availability` to other components, emits `rooms:booked`, rewrites `(booked)` in
 * messages, refuses tasks that try to book a room, puts bookings first in search results, and books
 * standing rooms each night for the people who asked it to, through their delegation.
 *
 * It also does what an assistant does: it reads any item's text as the system and answers each
 * person only from what they may read, follows indexing, streams an answer, fetches from a model
 * server, and retitles a booking as the assistant for a person.
 */
import {
  defineComponent,
  type Acting,
  type ComponentUserRequest,
  type ServerHost,
} from "@audit/component-sdk/server"
import { availability, type Availability } from "./availability.ts"

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const refusal = (error: unknown, status = 403) =>
  json({ error: error instanceof Error ? error.message : String(error) }, status)

interface RoomRow {
  readonly item_id: string
  readonly project_id: string
  readonly title: string
  readonly seats: number
  readonly created_by: string
}

/** Tomorrow, as `YYYY-MM-DD` (UTC): what a standing booking books. */
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)

const register = (host: ServerHost) => {
  /** The room, if `userId` may read it. */
  const readableRoom = async (userId: string, roomId: string) => {
    const [room] = await host.db.query<RoomRow>(
      `select * from rooms where item_id = $1 and ${host.items.readableSql(userId, "item_id")}`,
      [roomId],
    )
    return room
  }

  /** Books `room` for `day` as `as`; the caller checked `rooms:book`. Returns the booking's id. */
  const book = async (as: Acting, userId: string, room: RoomRow, title: string, day: string) => {
    const bookingId = await host.transaction(async (tx) => {
      const id = await tx.items.create(as, { type: "booking", title, parentId: room.item_id })
      await tx.query(
        "insert into bookings (item_id, room_id, title, day, booked_by) values ($1, $2, $3, $4, $5)",
        [id, room.item_id, title, day, userId],
      )
      await tx.emit("booked", { bookingId: id, roomId: room.item_id, title, day })
      return id
    })
    await host.notifications.send({
      userId: room.created_by,
      title: `${room.title} booked: ${title}`,
      path: `/bookings/${bookingId}`,
      kind: "booked",
      itemId: bookingId,
    })
    await host.realtime.publish({ to: "readers", itemId: room.item_id }, "bookings", {
      roomId: room.item_id,
    })
    return bookingId
  }

  host.items.define("room", {
    routes: async (ids) =>
      (
        await host.db.query<RoomRow>("select * from rooms where item_id = any($1::uuid[])", [ids])
      ).map((room) => ({ id: room.item_id, href: `/rooms/${room.item_id}`, title: room.title })),
    index: async (ids) =>
      (
        await host.db.query<RoomRow>("select * from rooms where item_id = any($1::uuid[])", [ids])
      ).map((room) => ({
        id: room.item_id,
        title: room.title,
        text: `${room.title}, a room with ${room.seats} seats`,
      })),
  })
  host.items.define("booking", {
    routes: async (ids) =>
      (
        await host.db.query<{ item_id: string; title: string; day: string }>(
          "select item_id, title, day::text from bookings where item_id = any($1::uuid[])",
          [ids],
        )
      ).map((booking) => ({
        id: booking.item_id,
        href: `/bookings/${booking.item_id}`,
        title: booking.title,
        startsAt: `${booking.day}T00:00:00Z`,
      })),
    // A series by its title, as `[[Weekly sync]]` names it; its occurrences are not names.
    named: async (names) =>
      (
        await host.db.query<{ item_id: string; title: string }>(
          "select item_id, title from bookings where series_id is null and lower(title) = any($1::text[])",
          [names],
        )
      ).map((booking) => ({ id: booking.item_id, name: booking.title, title: booking.title })),
    namedByTitle: true,
    // Only the booking's own words: its room's title is not shown to who cannot see the room.
    index: async (ids) =>
      (
        await host.db.query<{ item_id: string; title: string; day: string; note: unknown }>(
          "select item_id, title, day::text, note from bookings where item_id = any($1::uuid[])",
          [ids],
        )
      ).map((booking) => ({
        id: booking.item_id,
        title: booking.title,
        text: `${booking.title} on ${booking.day}`,
        content: booking.note,
      })),
  })

  const service: Availability = {
    free: async (roomId, day) => {
      const [row] = await host.db.query<{ n: number }>(
        "select count(*)::int as n from bookings where room_id = $1 and day = $2",
        [roomId, day],
      )
      return row?.n === 0
    },
    bookingsOn: async (day) => {
      const [row] = await host.db.query<{ n: number }>(
        "select count(*)::int as n from bookings where day = $1",
        [day],
      )
      return row?.n ?? 0
    },
  }
  host.services.provide(availability, service)

  host.http.route("GET", "/rooms", async ({ user }) =>
    json(
      await host.db.query(
        `select item_id as id, title, seats from rooms
         where ${host.items.readableSql(user.id, "item_id")} order by title`,
      ),
    ),
  )

  host.http.route("POST", "/rooms", async ({ request, user, person }) => {
    if (!(await host.people.holds(user.id, "manage"))) {
      return json({ error: "Managing rooms needs rooms:manage" }, 403)
    }
    const input = (await request.json()) as { projectId: string; title: string; seats: number }
    try {
      const id = await host.transaction(async (tx) => {
        const itemId = await tx.items.create(person, {
          type: "room",
          title: input.title,
          parentId: input.projectId,
          restricted: true,
        })
        await tx.query(
          "insert into rooms (item_id, project_id, title, seats, created_by) values ($1, $2, $3, $4, $5)",
          [itemId, input.projectId, input.title, input.seats, user.id],
        )
        return itemId
      })
      return json({ id }, 201)
    } catch (error) {
      return refusal(error)
    }
  })

  /** Grants (`role`) or, with `role: null`, revokes a person's access to a room. */
  host.http.route("POST", "/rooms/:id/access", async ({ params, request, person }) => {
    const input = (await request.json()) as {
      userId: string
      role: "viewer" | "editor" | "manager" | null
    }
    try {
      if (input.role === null) {
        await host.items.revoke(person, params.id!, { userId: input.userId })
      } else {
        await host.items.grant(person, params.id!, { userId: input.userId }, input.role)
      }
      return new Response(null, { status: 204 })
    } catch (error) {
      return refusal(error)
    }
  })

  host.http.route("GET", "/rooms/:id/bookings", async ({ params, user }) => {
    if ((await readableRoom(user.id, params.id!)) === undefined) return json({}, 404)
    return json(
      await host.db.query(
        `select item_id as id, title, day::text from bookings
         where room_id = $1 and ${host.items.readableSql(user.id, "item_id")} order by day, title`,
        [params.id],
      ),
    )
  })

  host.http.route(
    "POST",
    "/rooms/:id/bookings",
    async ({ params, request, user, person }: ComponentUserRequest) => {
      const room = await readableRoom(user.id, params.id!)
      if (room === undefined) return json({}, 404)
      if (!(await host.people.holds(user.id, "book", room.project_id))) {
        return json({ error: "Booking needs rooms:book in this project" }, 403)
      }
      const input = (await request.json()) as { title: string; day: string }
      try {
        return json({ id: await book(person, user.id, room, input.title, input.day) }, 201)
      } catch (error) {
        return refusal(error)
      }
    },
  )

  /**
   * A repeating booking and its first occurrence, in one transaction with core: both items, the
   * series' note (rich text, whose links become references), a guest's grant and the history entry
   * commit together. `fail` throws after all of it, to show that nothing stays.
   */
  host.http.route("POST", "/rooms/:id/series", async ({ params, request, user, person }) => {
    const room = await readableRoom(user.id, params.id!)
    if (room === undefined) return json({}, 404)
    if (!(await host.people.holds(user.id, "book", room.project_id))) {
      return json({ error: "Booking needs rooms:book in this project" }, 403)
    }
    const input = (await request.json()) as {
      title: string
      day: string
      note: unknown
      guestId: string
      fail?: boolean
    }
    try {
      const ids = await host.transaction(async (tx) => {
        const series = await tx.items.create(person, {
          type: "booking",
          title: input.title,
          parentId: room.item_id,
          restricted: true,
        })
        await tx.query(
          "insert into bookings (item_id, room_id, title, day, booked_by, note) values ($1, $2, $3, $4, $5, $6)",
          [series, room.item_id, input.title, input.day, user.id, JSON.stringify(input.note)],
        )
        const occurrence = await tx.items.create(person, {
          type: "booking",
          title: input.title,
          parentId: room.item_id,
        })
        await tx.query(
          "insert into bookings (item_id, room_id, title, day, booked_by, series_id) values ($1, $2, $3, $4, $5, $6)",
          [occurrence, room.item_id, input.title, input.day, user.id, series],
        )
        await tx.items.grant(person, series, { userId: input.guestId }, "viewer")
        await tx.items.record(person, series, "booking.series_created", { day: input.day })
        await tx.items.reindex([series, occurrence])
        if (input.fail === true) throw new Error("refused after everything was written")
        return { series, occurrence }
      })
      return json(ids, 201)
    } catch (error) {
      return refusal(error, 409)
    }
  })

  /** The bookings the person may read, a page at a time after `after` (an id), in id order. */
  host.http.route("GET", "/bookings", async ({ query, user }) => {
    const limit = Math.min(Number(query.get("limit") ?? "50"), 100)
    return json(
      await host.db.query(
        `select item_id as id, title from bookings
         where ${host.items.readableSql(user.id, "item_id")} and item_id > $1
         order by item_id limit $2`,
        [query.get("after") ?? "00000000-0000-0000-0000-000000000000", limit],
      ),
    )
  })

  /** Asks for the room to be booked every night for the next day, as the signed-in person. */
  host.http.route("POST", "/rooms/:id/standing", async ({ params, user, person }) => {
    const room = await readableRoom(user.id, params.id!)
    if (room === undefined) return json({}, 404)
    const delegationId = await host.delegations.grant(person, `Book ${room.title} every night`)
    await host.db.query(
      "insert into standing (delegation_id, user_id, room_id) values ($1, $2, $3)",
      [delegationId, user.id, room.item_id],
    )
    return json({ delegationId }, 201)
  })

  /** Runs the nightly job now, for whoever manages rooms. */
  host.http.route("POST", "/nightly", async ({ user }) => {
    if (!(await host.people.holds(user.id, "manage"))) return json({}, 403)
    await host.jobs.enqueue("nightly", {})
    return new Response(null, { status: 202 })
  })

  host.http.route("GET", "/nightly", async () =>
    json(await host.db.query("select user_id, outcome from nightly_runs order by id")),
  )

  host.jobs.handle("nightly", async () => {
    const rows = await host.db.query<{ delegation_id: string; user_id: string; room_id: string }>(
      "select * from standing order by delegation_id",
    )
    for (const row of rows) {
      const outcome = await (async () => {
        let as
        try {
          as = await host.delegations.use(row.delegation_id)
        } catch (error) {
          return `delegation: ${(error as Error).message}`
        }
        const room = await readableRoom(as.userId, row.room_id)
        if (room === undefined) return "refused: cannot see the room"
        if (!(await host.people.holds(as.userId, "book", room.project_id))) {
          return "refused: no rooms:book"
        }
        try {
          await book(as, as.userId, room, `Standing: ${room.title}`, tomorrow())
          return "booked"
        } catch (error) {
          return `refused: ${(error as Error).message}`
        }
      })()
      await host.db.query("insert into nightly_runs (user_id, outcome) values ($1, $2)", [
        row.user_id,
        outcome,
      ])
    }
  })

  // A room's share address (`https://rooms.example/r/<id>`) is a card for whoever may read the
  // room, and only for them; the address it shows is a workspace setting.
  host.links.provide("room", {
    parse: (url) => {
      const id = url.pathname.split("/")[2] ?? ""
      return /^[0-9a-f-]{36}$/.test(id) ? id : null
    },
    resolve: async (keys, userId) => {
      const readable = await host.items.readable(userId, keys)
      const found =
        readable.length === 0
          ? []
          : await host.db.query<RoomRow>("select * from rooms where item_id = any($1::uuid[])", [
              readable,
            ])
      const shareHost = await host.settings.workspace.get<string>("share_host")
      return Object.fromEntries(
        keys.map((key) => {
          const room = found.find((row) => row.item_id === key)
          return [
            key,
            room === undefined
              ? ({ state: "hidden" } as const)
              : ({
                  state: "visible",
                  card: {
                    kind: "room",
                    title: room.title,
                    subtitle: `${room.seats} seats`,
                    url: `${shareHost}/r/${room.item_id}`,
                    icon: "door-open",
                  },
                } as const),
          ]
        }),
      )
    },
  })
  // Cards show the share address: a new one is shown to everyone from now on.
  host.settings.onChange(async (change) => {
    if (change.scope === "workspace") await host.links.invalidateViewer("*", "room")
  })

  host.hooks.before("message.beforeCreate", async (input) => ({
    markdown: input.markdown.replaceAll("(booked)", "(booked in Rooms)"),
  }))
  host.hooks.before("task.beforeCreate", async (input) =>
    /^book (a )?room/i.test(input.title)
      ? { reject: "Book rooms in Rooms, not as tasks" }
      : { title: input.title },
  )

  // --- What an assistant does ------------------------------------------------------------------

  // Every item indexed anywhere, once per event even when delivered again.
  host.events.on(
    "ItemsIndexed",
    async (event) => {
      for (const item of event.data.items) {
        await host.db.query(
          `insert into indexed_items (event_id, reason, item_id, item_type) values ($1, $2, $3, $4)
           on conflict do nothing`,
          [event.id, event.data.reason, item.id, item.type],
        )
      }
    },
    { durable: true },
  )

  host.http.route("GET", "/indexed", async ({ query }) =>
    json(
      await host.db.query(
        "select reason, item_type from indexed_items where item_id = $1 order by id",
        [query.get("itemId")],
      ),
    ),
  )

  // Reads the items as the system, then answers from those the person may read.
  // Every live item, a page at a time: what its own index would be built from.
  host.http.route("GET", "/scan", async ({ query }) =>
    json(
      await host.items.scan({
        after: query.get("after"),
        limit: Number(query.get("limit") ?? "1000"),
      }),
    ),
  )

  host.http.route("POST", "/ask", async ({ request, user }) => {
    const { itemIds } = (await request.json()) as { itemIds: ReadonlyArray<string> }
    const texts = await host.items.text(itemIds)
    const readable = new Set(await host.items.readable(user.id, itemIds))
    return json({
      read: texts.length,
      answer: texts
        .filter((item) => readable.has(item.id))
        .map((item) => ({ id: item.id, text: item.text, replies: item.replies.length })),
    })
  })

  // The same, filtered by the host: only what the person may read, nothing deleted.
  host.http.route("POST", "/ask-for", async ({ request, user }) => {
    const { itemIds } = (await request.json()) as { itemIds: ReadonlyArray<string> }
    const texts = await host.items.textFor(user.id, itemIds)
    return json(
      texts.map((item) => ({ id: item.id, text: item.text, replies: item.replies.length })),
    )
  })

  // An answer token by token, until it is done or the person's access ends.
  host.http.route("GET", "/stream", async () => {
    let timer: Timer | undefined
    const encoder = new TextEncoder()
    let n = 0
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(() => {
          n += 1
          controller.enqueue(encoder.encode(`data: token ${n}\n\n`))
          if (n === 600) {
            clearInterval(timer)
            controller.close()
          }
        }, 50)
      },
      cancel() {
        clearInterval(timer)
      },
    })
    return new Response(body, { headers: { "content-type": "text/event-stream" } })
  })

  host.http.route("POST", "/fetch", async ({ request }) => {
    const { url } = (await request.json()) as { url: string }
    try {
      const response = await host.net.fetch(url)
      return json({ status: response.status, body: await response.text() })
    } catch (error) {
      return json({ error: error instanceof Error && "code" in error ? error.code : "failed" }, 502)
    }
  })

  // The assistant retitles a booking for the person: history shows the AI, for them.
  host.http.route("POST", "/bookings/:id/assist", async ({ params, request, person }) => {
    const { title } = (await request.json()) as { title: string }
    try {
      await host.items.update(person.assistant(), params.id!, { title })
      return json({}, 200)
    } catch (error) {
      return refusal(error)
    }
  })

  // Bookings come first in search results; a transformer only reorders or drops hits.
  host.hooks.transform("search.results", async (results) => [
    ...results.filter((result) => result.type === "rooms:booking"),
    ...results.filter((result) => result.type !== "rooms:booking"),
  ])
}

export default defineComponent({ register })
