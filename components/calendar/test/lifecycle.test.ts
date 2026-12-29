/**
 * The bundled calendar's lifecycle on a real server, after it adopted the built-in calendar's
 * place: on a fresh workspace it starts disabled; disabled, its pages, items, reminders and feed
 * are gone and come back with it, without a flood of the reminders that fell due meanwhile;
 * uninstalled and installed again it finds its data; `COMPONENTS=false` keeps the data and runs
 * none of it; purged, it takes the `calendar` and `event` items and nothing else, and only the
 * store brings it back, empty; a start that died between the core migration and the adoption
 * adopts on the next one; two servers starting at once adopt it once.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createDoc } from "@audit/application/docs/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import {
  client,
  eventually,
  freePort,
  signIn,
  spawnServer,
} from "@audit/server/test/component-helpers.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { readdir } from "node:fs/promises"

// A real server, restarts and pg-boss polling.
setDefaultTimeout(120_000)

const BASE = "/api/components/calendar"
const MINUTE = 60_000

let db: TestDatabase
let running: RunningServer | undefined
let api: ReturnType<typeof client>
let origin: string
let owner: Person
let ben: Person
let ownerCookie: string
let benCookie: string
let calendarId: string
let feedPath: string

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
  (await db.superuser`select status from public.components where id = 'calendar'`)[0]?.status as
    | string
    | undefined

const admin = (action: string) =>
  action === "enable"
    ? api.confirmed(`/api/admin/components/calendar/enable`, ownerCookie)
    : api.post(`/api/admin/components/calendar/${action}`, ownerCookie)

/** Ben's events in 2099 and around now, by title. */
const titlesFor = async (from: string, to: string) => {
  const response = await api.get(`${BASE}/events?from=${from}&to=${to}`, benCookie)
  if (response.status !== 200) return response.status
  return ((await response.json()) as ReadonlyArray<{ title: string }>).map((e) => e.title).sort()
}

const event = (title: string, startsAt: string, reminders: ReadonlyArray<number> = []) => ({
  title,
  startsAt,
  endsAt: new Date(Date.parse(startsAt) + 30 * MINUTE).toISOString(),
  allDay: false,
  timezone: "UTC",
  rrule: null,
  location: "",
  description: null,
  attendees: [{ principalType: "user", principalId: ben.userId }],
  reminders,
})

const createEvent = async (input: ReturnType<typeof event>) => {
  const response = await api.post(`${BASE}/calendars/${calendarId}/events`, benCookie, input)
  expect(response.status).toBe(201)
  return ((await response.json()) as { eventId: string }).eventId
}

/** What a search for `q` finds for Ben, as types. */
const searchTypes = async (q: string) => {
  const response = await api.get(`/api/search?q=${encodeURIComponent(q)}`, benCookie)
  expect(response.status).toBe(200)
  return ((await response.json()) as { hits: ReadonlyArray<{ type: string }> }).hits
    .map((hit) => hit.type)
    .sort()
}

const reminders = async () =>
  (
    await db.superuser`
      select group_key from public.notifications where kind = 'event_reminder' order by group_key`
  ).map((row: { group_key: string }) => row.group_key)

const feed = async () => {
  const response = await fetch(`${origin}${feedPath}`)
  return {
    status: response.status,
    calendar: response.headers.get("content-type")?.startsWith("text/calendar") === true,
  }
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
  await start()
}, 120_000)

afterAll(async () => {
  await stop()
  await db?.drop()
})

describe("the adopted calendar", () => {
  test("starts disabled on a fresh workspace, and opens once enabled", async () => {
    expect(await status()).toBe("disabled")
    expect((await api.get(`${BASE}/calendars`, benCookie)).status).toBe(404)
    expect((await admin("enable")).status).toBe(200)
    expect(await status()).toBe("enabled")
    const made = await api.post(`${BASE}/calendars`, benCookie, { name: "Ben's", color: "#336699" })
    expect(made.status).toBe(201)
    calendarId = ((await made.json()) as { id: string }).id
    await createEvent(event("Zebrafinch planning", "2099-03-01T09:00:00.000Z"))
    feedPath = ((await (await api.post(`${BASE}/feed`, benCookie)).json()) as { url: string }).url
    expect(await feed()).toEqual({ status: 200, calendar: true })
    await eventually(async () =>
      (await searchTypes("Zebrafinch")).includes("event") ? true : undefined,
    )
  })

  test("disabled, hides its items, sends no reminders and closes the feed; enabled, all is back without a flood", async () => {
    const running = await createEvent(event("Zebrafinch standup", "2099-04-01T09:00:00.000Z", [10]))
    const over = await createEvent(event("Zebrafinch retro", "2099-04-02T09:00:00.000Z", [10]))
    expect((await admin("disable")).status).toBe(200)

    expect((await api.get(`${BASE}/calendars`, benCookie)).status).toBe(404)
    expect((await feed()).calendar).toBe(false)
    expect(await searchTypes("Zebrafinch")).toEqual([])

    // While it is off, one event starts (and still runs) and the other runs its whole time: both
    // reminders fall due, their jobs as the queue holds them.
    const now = Math.floor(Date.now() / MINUTE) * MINUTE
    const move = async (eventId: string, startsAt: number) => {
      await db.superuser`
        update component_calendar.events
        set starts_at = ${new Date(startsAt)}, ends_at = ${new Date(startsAt + 30 * MINUTE)}
        where id = ${eventId}`
      const moved = await db.superuser`
        update pgboss.job
        set start_after = now(),
          singleton_key = ${`calendar:reminder:${eventId}:10:${startsAt}`},
          data = jsonb_set(data, '{data,startsAt}', to_jsonb(${new Date(startsAt).toISOString()}::text))
        where name = 'component.job' and data->>'component' = 'calendar'
          and data->'data'->>'eventId' = ${eventId} and state = 'created'
        returning id`
      expect(moved).toHaveLength(1)
    }
    await move(running, now - 5 * MINUTE)
    await move(over, now - 2 * 60 * MINUTE)
    // Nothing to wait for: the proof is that no reminder comes while the queue keeps polling.
    await Bun.sleep(3_000)
    expect(await reminders()).toEqual([])

    expect((await admin("enable")).status).toBe(200)
    expect(await titlesFor("2099-01-01T00:00:00Z", "2099-12-01T00:00:00Z")).toEqual([
      "Zebrafinch planning",
    ])
    expect(await feed()).toEqual({ status: 200, calendar: true })
    await eventually(async () =>
      (await searchTypes("Zebrafinch")).includes("event") ? true : undefined,
    )
    await eventually(async () => ((await reminders()).length > 0 ? true : undefined))
    // A second reminder (the over one, or this one twice) would come within the next polls.
    await Bun.sleep(3_000)
    expect(await reminders()).toEqual([
      `component:calendar:event_reminder:${running}:${now - 5 * MINUTE}:10`,
    ])
  })

  test("uninstalled and installed again, it finds its data", async () => {
    expect((await admin("uninstall")).status).toBe(200)
    expect(await status()).toBe("uninstalled")
    expect((await api.get(`${BASE}/calendars`, benCookie)).status).toBe(404)
    expect((await feed()).calendar).toBe(false)

    const [file = ""] = (await readdir(db.config.componentsDir)).filter((name) =>
      name.startsWith("calendar-"),
    )
    const installed = await api.install(file, ownerCookie)
    expect(installed.status).toBe(200)
    expect(await status()).toBe("enabled")
    expect(await titlesFor("2099-01-01T00:00:00Z", "2099-12-01T00:00:00Z")).toEqual([
      "Zebrafinch planning",
    ])
    expect(await feed()).toEqual({ status: 200, calendar: true })
  })

  test("with COMPONENTS=false its data stays and none of it runs", async () => {
    const before = await entityCounts()
    await stop()
    await start(false)
    expect(await status()).toBe("enabled")
    expect((await api.get(`${BASE}/calendars`, benCookie)).status).toBe(404)
    expect((await feed()).calendar).toBe(false)
    expect(await entityCounts()).toEqual(before)
    await stop()
    await start()
    expect(await titlesFor("2099-01-01T00:00:00Z", "2099-12-01T00:00:00Z")).toEqual([
      "Zebrafinch planning",
    ])
  })

  test("a start that died between the core migration and the adoption adopts on the next", async () => {
    await stop()
    // The adoption is one transaction: a crash in it leaves the moved data and no component row.
    await db.superuser`delete from public.components where id = 'calendar'`
    await start()
    expect(await status()).toBe("enabled")
    const migrations = await db.superuser`
      select name from public.component_migrations where component_id = 'calendar' order by name`
    expect(migrations.map((row: { name: string }) => row.name)).toEqual(["0001_calendar.sql"])
    expect(await titlesFor("2099-01-01T00:00:00Z", "2099-12-01T00:00:00Z")).toEqual([
      "Zebrafinch planning",
    ])
    expect(await feed()).toEqual({ status: 200, calendar: true })
  })

  test("purged, it takes the calendar and event items and nothing else; only the store brings it back, empty", async () => {
    await runAs(
      db,
      owner.actor,
    )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Zebrafinch notes" }))
    const before = await entityCounts()
    expect(before["event"]).toBeGreaterThan(0)
    expect(before["calendar"]).toBeGreaterThan(0)
    const otherNotifications = async () =>
      (
        await db.superuser`
          select count(*)::int as n from public.notifications where kind not like 'event_%'`
      )[0]?.n as number

    const others = await otherNotifications()
    expect((await admin("uninstall")).status).toBe(200)
    const purged = await api.post("/api/admin/components/calendar/purge", ownerCookie, {
      confirm: "calendar",
    })
    expect(purged.status).toBe(200)

    const { calendar: _calendar, event: _event, ...kept } = before
    expect(await entityCounts()).toEqual(kept)
    expect(await reminders()).toEqual([])
    expect(await otherNotifications()).toBe(others)
    expect(
      await db.superuser`select 1 from pg_namespace where nspname = 'component_calendar'`,
    ).toEqual([])

    await stop()
    await start()
    expect(await status()).toBeUndefined()
    expect((await api.installOfficial("calendar", ownerCookie)).status).toBe(200)
    expect(await titlesFor("2099-01-01T00:00:00Z", "2099-12-01T00:00:00Z")).toEqual([])
    expect((await feed()).status).toBe(404)
  })
})

test("two servers starting at once on an upgraded workspace adopt it once", async () => {
  const fresh = await makeTestDatabase()
  await setupWorkspace(fresh)
  const servers = await Promise.all([spawnServer(fresh.config), spawnServer(fresh.config)])
  try {
    expect(
      await fresh.superuser`select id, status from public.components where id = 'calendar'`,
    ).toEqual([{ id: "calendar", status: "disabled" }])
    const adopted = await fresh.superuser`
      select count(*)::int as n from public.trail_events where action = 'component.adopted'
        and meta -> 'details' ->> 'componentId' = 'calendar'`
    expect(adopted[0]?.n).toBe(1)
    const migrations = await fresh.superuser`
      select name from public.component_migrations where component_id = 'calendar'`
    expect(migrations.map((row: { name: string }) => row.name)).toEqual(["0001_calendar.sql"])
  } finally {
    await Promise.all(servers.map((server) => server.crash()))
    await fresh.drop()
  }
})
