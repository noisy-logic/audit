/**
 * The personal iCal feed. Its address holds a random token, the only credential; only its hash is
 * kept. The feed holds what its person may read now (their deactivation, or anything that withdraws
 * their access, ends it), as iCal: one VEVENT per series with its RRULE and EXDATEs, and one per
 * edited occurrence with RECURRENCE-ID under its series' UID.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { createHash, randomBytes } from "node:crypto"
import { type IcsEvent, renderIcs } from "./ics.ts"
import { store } from "./store.ts"

/** The public path the feed answers on, kept from the built-in calendar. */
export const FEED_ALIAS = "/ical/:file"

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex")

/** The UID a series and its edited occurrences share in iCal. */
export const icsUid = (eventId: string) => `${eventId}@audit`

export interface Feed {
  /** A new address for the person; the previous one stops working. */
  readonly regenerate: (userId: string) => Promise<{ readonly url: string }>
  /** Turns the person's feed off. */
  readonly disable: (userId: string) => Promise<void>
  readonly enabled: (userId: string) => Promise<boolean>
  /** The feed behind a token, or `undefined` for an unknown one or someone no longer active. */
  readonly render: (token: string) => Promise<string | undefined>
  /** One calendar's events the person may read, as an `.ics` file. */
  readonly exportCalendar: (userId: string, calendarId: string) => Promise<string>
}

export const createFeed = (host: ServerHost, now: () => Date = () => new Date()): Feed => {
  const db = store(host.db)

  /** The person's live series and edited occurrences, as iCal, optionally of one calendar. */
  const eventsFor = async (userId: string, calendarId?: string) => {
    const rows = (await db.readableEvents(host.items.readableSql(userId, "e.id"))).filter(
      (row) => calendarId === undefined || row.calendarId === calendarId,
    )
    const titles = new Map<string, string>()
    for (let at = 0; at < rows.length; at += 1_000) {
      for (const item of await host.items.details(rows.slice(at, at + 1_000).map((r) => r.id))) {
        titles.set(item.id, item.title)
      }
    }
    const series = new Map(
      rows.filter((row) => row.recurrenceParentId === null).map((row) => [row.id, row]),
    )
    const out: Array<IcsEvent> = []
    for (const row of series.values()) {
      out.push({
        uid: icsUid(row.id),
        title: titles.get(row.id) ?? "",
        location: row.location,
        allDay: row.allDay,
        timezone: row.timezone,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        rrule: row.rrule,
        exdates: row.exdates,
        recurrence: null,
      })
    }
    for (const row of rows) {
      if (row.recurrenceParentId === null || row.originalStart === null) continue
      const parent = series.get(row.recurrenceParentId)
      if (parent === undefined) continue
      out.push({
        uid: icsUid(parent.id),
        title: titles.get(row.id) || (titles.get(parent.id) ?? ""),
        location: row.location,
        allDay: row.allDay,
        timezone: row.timezone,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        rrule: null,
        exdates: [],
        recurrence: { at: row.originalStart, timezone: parent.timezone, allDay: parent.allDay },
      })
    }
    return renderIcs(out, now())
  }

  return {
    regenerate: async (userId) => {
      const token = randomBytes(32).toString("base64url")
      await host.db.query(
        `insert into feed_tokens (user_id, token_hash) values ($1, $2)
         on conflict (user_id) do update set token_hash = excluded.token_hash, created_at = now()`,
        [userId, tokenHash(token)],
      )
      return { url: `/ical/${token}.ics` }
    },
    disable: async (userId) => {
      await host.db.query("delete from feed_tokens where user_id = $1", [userId])
    },
    enabled: async (userId) =>
      (await host.db.query("select 1 from feed_tokens where user_id = $1", [userId])).length > 0,
    render: async (token) => {
      if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return undefined
      const [owner] = await host.db.query<{ user_id: string }>(
        "select user_id from feed_tokens where token_hash = $1",
        [tokenHash(token)],
      )
      if (owner === undefined || (await host.people.get(owner.user_id)) === null) return undefined
      return eventsFor(owner.user_id)
    },
    exportCalendar: (userId, calendarId) => eventsFor(userId, calendarId),
  }
}
