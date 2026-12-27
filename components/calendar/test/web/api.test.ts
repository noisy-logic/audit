import { describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import { eventActions } from "../../src/web/actions.ts"
import { fetchEvents } from "../../src/web/api.ts"
import type { CalendarHost } from "../../src/web/host.ts"
import { translatorFor } from "../../src/web/i18n.ts"

const wireOccurrence = {
  eventId: "e1",
  calendarId: "c1",
  title: "Sync",
  occurrenceStart: "2026-06-10T09:00:00.000Z",
  startsAt: "2026-06-10T09:00:00.000Z",
  endsAt: "2026-06-10T10:00:00.000Z",
  allDay: false,
  timezone: "UTC",
  rrule: null,
  isOverride: false,
  location: "",
  description: null,
  attendees: [],
  reminders: [],
  version: 3,
  createdBy: null,
  links: [],
}

/** A host answering each request with `answer`, keeping what was asked and said. */
const hostAnswering = (answer: (path: string, init?: RequestInit) => Response) => {
  const asked: Array<{ path: string; body: unknown }> = []
  const said: Array<string> = []
  let heard = Promise.withResolvers<void>()
  const say = (message: string) => {
    said.push(message)
    heard.resolve()
    heard = Promise.withResolvers<void>()
  }
  const host: CalendarHost = {
    locale: "en",
    fetch: async (path, init) => {
      asked.push({
        path,
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      })
      return answer(path, init)
    },
    pageUrl: (path) => `https://audit.example.com/x/calendar${path}`,
    toast: { success: say, error: say },
    copy: async () => {},
    onRealtime: () => () => {},
  }
  // Resolves at the next notice: a write ends with one.
  return { host, asked, said, notice: () => heard.promise }
}

describe("the calendar's routes from the browser", () => {
  test("occurrences arrive with their instants as dates and go back as the same text", async () => {
    const { host, asked, said, notice } = hostAnswering((path) =>
      path.startsWith("/events?")
        ? Response.json([wireOccurrence])
        : new Response(null, { status: 204 }),
    )
    const [occurrence] = await fetchEvents(host, "2026-06-01T00:00:00Z", "2026-07-01T00:00:00Z")
    expect(occurrence?.startsAt).toEqual(new Date("2026-06-10T09:00:00Z"))
    expect(asked[0]?.path).toBe("/events?from=2026-06-01T00%3A00%3A00Z&to=2026-07-01T00%3A00%3A00Z")

    const t = await translatorFor("en")
    const menu = eventActions({ host, client: new QueryClient(), t }, occurrence!)
    const deleted = notice()
    menu[2]?.[0]?.run?.()
    await deleted
    expect(asked[1]).toEqual({
      path: "/events/e1/delete",
      body: { scope: "all", occurrenceStart: "2026-06-10T09:00:00.000Z", version: 3 },
    })
    expect(said).toEqual(["Event deleted"])
  })

  test("a refused write says why in the reader's language", async () => {
    const { host, said, notice } = hostAnswering(() =>
      Response.json({ error: { code: "conflict", message: "stale" } }, { status: 409 }),
    )
    const t = await translatorFor("pt-BR")
    const occurrence = {
      ...wireOccurrence,
      occurrenceStart: new Date(),
      startsAt: new Date(),
      endsAt: new Date(),
    }
    const rsvp = eventActions({ host, client: new QueryClient(), t }, occurrence)[0]?.[1]
    const refused = notice()
    rsvp?.children?.[0]?.run?.()
    await refused
    expect(said).toEqual(["Isto foi alterado em outro lugar. Recarregue e tente de novo."])
  })
})
