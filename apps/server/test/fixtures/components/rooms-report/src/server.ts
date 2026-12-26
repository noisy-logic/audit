/**
 * Rooms report: posts each booking Rooms makes to a channel, as the person who set the report up,
 * with the day's count from `rooms.availability`. It cannot run without Rooms. Written only
 * against `@audit/component-sdk`; its copy of the service's type stands in for Rooms' published
 * types.
 */
import { defineComponent, eventRef, serviceRef, type ServerHost } from "@audit/component-sdk/server"

interface Availability {
  readonly free: (roomId: string, day: string) => Promise<boolean>
  readonly bookingsOn: (day: string) => Promise<number>
}

/** What `rooms:booked` carries, as Rooms documents it. */
interface Booked {
  readonly bookingId: string
  readonly roomId: string
  readonly title: string
  readonly day: string
}

// A consumer names the service; the versions it accepts are in its manifest.
const availability = serviceRef<Availability>("rooms.availability")
const booked = eventRef<Booked>("rooms:booked")

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const register = (host: ServerHost) => {
  const rooms = host.services.require(availability)

  host.events.on(
    booked,
    async (event) => {
      const { bookingId, title, day } = event.data
      const fresh = await host.db.query(
        `insert into seen (event_id, type, entity_id, title) values ($1, $2, $3, $4)
         on conflict do nothing returning event_id`,
        [event.id, event.type, bookingId, title],
      )
      const [target] = await host.db.query<{ channel_id: string; delegation_id: string }>(
        "select channel_id, delegation_id from target",
      )
      if (fresh.length === 0 || target === undefined) return
      const as = await host.delegations.use(target.delegation_id)
      const count = await rooms.bookingsOn(day)
      await host.chat.post(as, target.channel_id, `Booked: ${title} on ${day} (${count} that day)`)
    },
    { durable: true },
  )

  host.events.on(
    "TaskChanged",
    async (event) => {
      await host.db.query(
        "insert into seen (event_id, type, entity_id) values ($1, $2, $3) on conflict do nothing",
        [event.id, event.type, event.entityId],
      )
    },
    { durable: true },
  )

  host.http.route("POST", "/target", async ({ request, person }) => {
    const { channelId } = (await request.json()) as { channelId: string }
    const delegationId = await host.delegations.grant(person, "Post room bookings to a channel")
    await host.db.query(
      `insert into target (channel_id, delegation_id) values ($1, $2)
       on conflict (id) do update set channel_id = excluded.channel_id, delegation_id = excluded.delegation_id`,
      [channelId, delegationId],
    )
    return json({ delegationId }, 201)
  })

  host.http.route("GET", "/seen", async () =>
    json(await host.db.query("select type, entity_id, title from seen order by type, title")),
  )

  host.http.route("GET", "/today", async ({ query }) => {
    try {
      return json({ bookings: await rooms.bookingsOn(query.get("day") ?? "") })
    } catch (error) {
      return json({ error: error instanceof Error && "code" in error ? error.code : error }, 503)
    }
  })

  host.cli.command("summary", async (args, io) => {
    const [row] = await host.db.query<{ n: number }>("select count(*)::int as n from seen")
    io.print(`seen ${row?.n ?? 0} events`)
    io.print(`bookings on ${args[0]}: ${await rooms.bookingsOn(args[0] ?? "")}`)
  })

  host.seed(async () => {
    await host.db.query("insert into demo (note) values ($1)", [
      `demo with ${await rooms.bookingsOn("2026-01-01")} bookings`,
    ])
  })
}

export default defineComponent({ register })
