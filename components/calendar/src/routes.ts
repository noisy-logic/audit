/**
 * The calendar's routes under `/api/components/calendar`, for signed-in members, and its public
 * paths: the feed at `/ical/<token>.ics` (its address from before it was a component) and the old
 * calendar pages, which lead to its page while it runs.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { MAX_WINDOW_MS, type CalendarService } from "./calendar.ts"
import type { Feed } from "./feed.ts"
import { json, readJson, router } from "./http/respond.ts"
import {
  array,
  boolean,
  instant,
  integer,
  Invalid,
  isUuid,
  nullable,
  object,
  oneOf,
  optional,
  richDoc,
  string,
  uuid,
} from "./http/validate.ts"
import { EVENT_LINK_KINDS, RESPONSE_STATUSES } from "./types.ts"

const NAME = string({ min: 1, max: 120 })
const COLOR = string({ max: 7, pattern: /^#[0-9a-fA-F]{6}$/ })
const TITLE = string({ min: 1, max: 300 })
const SCOPE = oneOf("this", "following", "all")
const ATTENDEE = object({ principalType: oneOf("user", "team"), principalId: uuid })
const REMINDER = integer(0, 10080)

const EVENT = object({
  title: TITLE,
  startsAt: instant,
  endsAt: instant,
  allDay: boolean,
  timezone: string({ min: 1, max: 64 }),
  rrule: nullable(string({ min: 1, max: 500 })),
  location: string({ max: 500 }),
  description: nullable(richDoc),
  attendees: array(ATTENDEE, 200),
  reminders: array(REMINDER, 10),
})

const EVENT_PATCH = object({
  scope: SCOPE,
  occurrenceStart: optional(instant),
  calendarId: optional(uuid),
  title: optional(TITLE),
  startsAt: optional(instant),
  endsAt: optional(instant),
  allDay: optional(boolean),
  timezone: optional(string({ min: 1, max: 64 })),
  rrule: optional(nullable(string({ min: 1, max: 500 }))),
  location: optional(string({ max: 500 })),
  description: optional(nullable(richDoc)),
  attendees: optional(array(ATTENDEE, 200)),
  reminders: optional(array(REMINDER, 10)),
  version: integer(1, Number.MAX_SAFE_INTEGER),
})

const LINK = object({ kind: oneOf(...EVENT_LINK_KINDS), targetId: uuid })

/** A window of at most a year, `to` after `from`, from the query. */
const windowOf = (query: URLSearchParams) => {
  const from = instant(query.get("from") ?? undefined, "from")
  const to = instant(query.get("to") ?? undefined, "to")
  if (to.getTime() <= from.getTime()) throw new Invalid("to", "must be after from")
  if (to.getTime() - from.getTime() > MAX_WINDOW_MS) {
    throw new Invalid("to", "may be at most a year after from")
  }
  return { from, to }
}

/** A path segment that must be an id; anything else names nothing. */
const idParam = (params: Readonly<Record<string, string>>, name: string) => {
  const value = params[name]
  if (!isUuid(value)) throw new Invalid(name, "must be an id")
  return value.toLowerCase()
}

const NO_CONTENT = () =>
  new Response(null, { status: 204, headers: { "cache-control": "no-store" } })

const ICS_HEADERS = {
  "content-type": "text/calendar; charset=utf-8",
  "cache-control": "private, no-store",
}

export const calendarRoutes = (host: ServerHost, calendar: CalendarService, feed: Feed): void => {
  const route = router(host)

  route("GET", "/calendars", async ({ user }) => json(await calendar.listCalendars(user.id)))

  route("POST", "/calendars", async ({ request, person }) => {
    const input = await readJson(
      request,
      object({
        name: NAME,
        color: COLOR,
        teamId: optional(nullable(uuid)),
        projectId: optional(uuid),
      }),
    )
    return json(await calendar.createCalendar(person, input), 201)
  })

  route("PATCH", "/calendars/:calendarId", async ({ request, params, person }) => {
    const input = await readJson(
      request,
      object({
        name: optional(NAME),
        color: optional(COLOR),
        version: integer(1, Number.MAX_SAFE_INTEGER),
      }),
    )
    return json(await calendar.updateCalendar(person, idParam(params, "calendarId"), input))
  })

  route("POST", "/calendars/:calendarId/delete", async ({ params, person }) => {
    await calendar.deleteCalendar(person, idParam(params, "calendarId"))
    return NO_CONTENT()
  })

  route("GET", "/calendars/:calendarId/export", async ({ params, user }) => {
    const calendarId = idParam(params, "calendarId")
    // Not found, as a missing one, for a calendar the person may not read.
    if (!(await calendar.listCalendars(user.id)).some((found) => found.id === calendarId)) {
      return json({ error: { code: "not_found", message: "Not found" } }, 404)
    }
    return new Response(await feed.exportCalendar(user.id, calendarId), {
      headers: {
        ...ICS_HEADERS,
        "content-disposition": `attachment; filename="calendar-${calendarId}.ics"`,
      },
    })
  })

  route("POST", "/calendars/:calendarId/events", async ({ request, params, person }) => {
    const input = await readJson(request, EVENT)
    return json(await calendar.createEvent(person, idParam(params, "calendarId"), input), 201)
  })

  route("POST", "/calendars/:calendarId/import", async ({ request, params, person }) => {
    const input = await readJson(request, object({ ics: string({ max: 2_000_000 }) }))
    return json(await calendar.importIcs(person, idParam(params, "calendarId"), input.ics))
  })

  route("GET", "/events", async ({ query, user }) => {
    const { from, to } = windowOf(query)
    return json(await calendar.occurrences(user.id, from, to))
  })

  route("GET", "/events/:eventId", async ({ params, user }) =>
    json(await calendar.eventOccurrence(user.id, idParam(params, "eventId"))),
  )

  // A task or a doc a new event is scheduled for: its title, its ref and its project.
  route("GET", "/schedule/:itemId", async ({ params, user }) =>
    json(await calendar.scheduleTarget(user.id, idParam(params, "itemId"))),
  )

  // The events scheduled for a task or a doc, for its section.
  route("GET", "/linked/:itemId", async ({ params, user }) =>
    json(await calendar.linkedEvents(user.id, idParam(params, "itemId"))),
  )

  // Members and teams an event may invite, as the person may see them.
  route("GET", "/invitable", async ({ query, user }) => {
    const q = (query.get("q") ?? "").trim().slice(0, 100)
    const [members, teams] = await Promise.all([
      host.people.search(user.id, q, 50),
      host.people.teams(user.id),
    ])
    const text = q.toLowerCase()
    return json([
      ...members.map((member) => ({
        type: "user",
        id: member.id,
        name: member.name,
        projectId: null,
      })),
      ...teams
        .filter((team) => team.name.toLowerCase().includes(text))
        .map((team) => ({ type: "team", id: team.id, name: team.name, projectId: team.projectId })),
    ])
  })

  route("PATCH", "/events/:eventId", async ({ request, params, person }) => {
    const input = await readJson(request, EVENT_PATCH)
    await calendar.updateEvent(person, idParam(params, "eventId"), input)
    return NO_CONTENT()
  })

  route("POST", "/events/:eventId/delete", async ({ request, params, person }) => {
    const input = await readJson(
      request,
      object({
        scope: SCOPE,
        occurrenceStart: optional(instant),
        version: integer(1, Number.MAX_SAFE_INTEGER),
      }),
    )
    await calendar.deleteEvent(person, idParam(params, "eventId"), input)
    return NO_CONTENT()
  })

  route("POST", "/events/:eventId/rsvp", async ({ request, params, person }) => {
    const input = await readJson(request, object({ response: oneOf(...RESPONSE_STATUSES) }))
    await calendar.rsvp(person, idParam(params, "eventId"), input.response)
    return NO_CONTENT()
  })

  route("POST", "/events/:eventId/links", async ({ request, params, person }) => {
    const input = await readJson(request, LINK)
    await calendar.link(person, idParam(params, "eventId"), input.kind, input.targetId, true)
    return NO_CONTENT()
  })

  route("POST", "/events/:eventId/links/unlink", async ({ request, params, person }) => {
    const input = await readJson(request, LINK)
    await calendar.link(person, idParam(params, "eventId"), input.kind, input.targetId, false)
    return NO_CONTENT()
  })

  route("GET", "/tasks", async ({ query, user }) => {
    const { from, to } = windowOf(query)
    const projectId = query.get("projectId")
    if (projectId !== null && !isUuid(projectId)) throw new Invalid("projectId", "must be an id")
    return json(await calendar.dueTasks(user.id, from, to, projectId ?? undefined))
  })

  route("GET", "/feed", async ({ user }) => json({ enabled: await feed.enabled(user.id) }))

  // The address is shown once, when it is made; only its hash is kept.
  route("POST", "/feed", async ({ user }) => json(await feed.regenerate(user.id)))

  route("POST", "/feed/disable", async ({ user }) => {
    await feed.disable(user.id)
    return NO_CONTENT()
  })

  // The feed: its token is the only credential, and what it answers is private to its person.
  host.http.hook("GET", "/ical/:file", async ({ params }) => {
    const file = params["file"] ?? ""
    const body = file.endsWith(".ics")
      ? await feed.render(file.slice(0, -".ics".length))
      : undefined
    return body === undefined
      ? new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } })
      : new Response(body, { headers: ICS_HEADERS })
  })

  // The pages of the built-in calendar, kept in notifications, emails and bookmarks, lead to its
  // page with the same query (an event and its day).
  host.http.hook("GET", "/calendar", async ({ query }) => redirect(`/x/${host.id}/`, query))
  host.http.hook("GET", "/p/:slug/calendar", async ({ params, query }) => {
    const next = new URLSearchParams(query)
    next.set("project", params["slug"] ?? "")
    return redirect(`/x/${host.id}/`, next)
  })
}

/** A redirect to one of its pages, keeping only the query it understands. */
const redirect = (path: string, query: URLSearchParams) => {
  const kept = new URLSearchParams()
  for (const name of ["event", "date", "project"]) {
    const value = query.get(name)
    // A project's address keeps the letters of its name, in any script.
    if (value !== null && /^[\p{L}\p{M}\p{N}-]{1,64}$/u.test(value)) kept.set(name, value)
  }
  const search = kept.toString()
  return new Response(null, {
    status: 302,
    headers: { location: search === "" ? path : `${path}?${search}`, "cache-control": "no-store" },
  })
}
