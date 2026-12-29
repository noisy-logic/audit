import "../../../../packages/web-core/test/dom.ts"
import { expect, test } from "bun:test"
import { mountSlot } from "@audit/component-sdk/testing/web"
import type { SectionProps } from "@audit/component-sdk/web"
import web from "../../src/web.tsx"
import type { Attendee, ResponseStatus } from "../../src/types.ts"

const ME = "user-1"
const DAY = 86_400_000

/** Lets the fake server's answers (promises, no timers) reach the section. */
const settle = async () => {
  for (let turn = 0; turn < 40; turn++) await Bun.sleep(0)
}

/** Midnight UTC `days` from today; the tests read the calendar in UTC. */
const midnight = (days: number) => {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * DAY)
}

const occurrence = (
  eventId: string,
  title: string,
  startsAt: Date,
  endsAt: Date,
  options: { allDay?: boolean; response?: ResponseStatus } = {},
) => ({
  eventId,
  calendarId: "cal-1",
  title,
  occurrenceStart: startsAt.toISOString(),
  startsAt: startsAt.toISOString(),
  endsAt: endsAt.toISOString(),
  allDay: options.allDay ?? false,
  timezone: "UTC",
  rrule: null,
  isOverride: false,
  location: "",
  description: null,
  attendees:
    options.response === undefined
      ? []
      : [{ principalType: "user" as const, principalId: ME, response: options.response }],
  reminders: [],
  version: 1,
  createdBy: "user-2",
  links: [],
})

const CALENDAR = {
  id: "cal-1",
  projectId: null,
  ownerUserId: ME,
  teamId: null,
  name: "Mine",
  color: "#4f46e5",
  version: 1,
  access: { edit: true, manage: true },
  projectSlug: null,
}

const HOME: SectionProps = { on: "home", id: ME, projectId: null }

/** The home section over a server holding `events`; answers change the invitation's response. */
const mountHome = (
  events: Array<{ readonly eventId: string; attendees: ReadonlyArray<Attendee> }>,
) => {
  const answers: Array<{ eventId: string; response: ResponseStatus }> = []
  return {
    answers,
    mounted: mountSlot(web.sections!.home_events!, HOME, {
      componentId: "calendar",
      routes: ({ method, path, body }) => {
        if (method === "GET" && path === "/calendars") return [CALENDAR]
        if (method === "GET" && path.startsWith("/events?")) return events
        const rsvp = /^\/events\/([^/]+)\/rsvp$/.exec(path)
        if (method === "POST" && rsvp !== null) {
          const { response } = body as { response: ResponseStatus }
          answers.push({ eventId: rsvp[1]!, response })
          const found = events.find((event) => event.eventId === rsvp[1])
          if (found !== undefined)
            found.attendees = [{ principalType: "user", principalId: ME, response }]
          return new Response(null, { status: 204 })
        }
        return undefined
      },
    }),
  }
}

const headings = (element: HTMLElement) =>
  [...element.querySelectorAll("h3")].map((heading) => heading.textContent)

test("home lists the next events under their day, no heading for a day without any, invitations once", async () => {
  const { mounted } = mountHome([
    occurrence(
      "gone",
      "Yesterday's standup",
      midnight(-1),
      new Date(midnight(-1).getTime() + 3_600_000),
    ),
    occurrence("trip", "Offsite", midnight(1), midnight(2), { allDay: true }),
    occurrence(
      "review",
      "Design review",
      new Date(midnight(1).getTime() + 10 * 3_600_000),
      new Date(midnight(1).getTime() + 11 * 3_600_000),
    ),
    // Waiting for an answer: listed once, under the invitations.
    occurrence(
      "ask",
      "Tomorrow's ask",
      new Date(midnight(1).getTime() + 9 * 3_600_000),
      new Date(midnight(1).getTime() + 10 * 3_600_000),
      { response: "needs_action" },
    ),
  ])
  const home = await mounted
  await settle()
  expect(headings(home.element)).toEqual(["Tomorrow", "Invitations"])
  const rows = [...home.element.querySelectorAll(".cal-home-row")].map((row) => row.textContent)
  expect(rows).toEqual(["All dayOffsite", "10:00 AMDesign review"])
  expect(home.element.textContent).not.toContain("Yesterday's standup")
  const link = home.element.querySelector<HTMLAnchorElement>(".cal-home-row a")!
  link.click()
  expect(home.visited).toEqual(["/x/calendar/?event=trip"])
  home.unmount()
})

test("with neither events nor invitations, home says so in one quiet line", async () => {
  const { mounted } = mountHome([])
  const home = await mounted
  await settle()
  expect(headings(home.element)).toEqual([])
  expect(home.element.textContent).toBe(
    "Nothing planned for today or tomorrow, and no invitations waiting.",
  )
  home.unmount()
})

test("answering an invitation keeps the focus on the answer, says it, and can be undone", async () => {
  const start = midnight(3)
  const { answers, mounted } = mountHome([
    occurrence("party", "Launch party", start, new Date(start.getTime() + 3_600_000), {
      response: "needs_action",
    }),
  ])
  const home = await mounted
  await settle()
  expect(headings(home.element)).toEqual(["Invitations"])
  const group = home.element.querySelector('[role="group"]')!
  expect(group.getAttribute("aria-label")).toBe("Your answer to “Launch party”")
  const going = [...group.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Going"),
  )!
  going.focus()
  going.click()
  await settle()
  expect(answers).toEqual([{ eventId: "party", response: "accepted" }])
  // The row stays after the refetch that no longer lists it as waiting, with the answer pressed.
  expect(going.isConnected).toBe(true)
  expect(document.activeElement).toBe(going)
  expect(going.getAttribute("aria-pressed")).toBe("true")
  const said = home.toasts.at(-1)!
  expect(said.title).toBe("Going: “Launch party”")
  said.action!.onClick()
  await settle()
  expect(answers.at(-1)).toEqual({ eventId: "party", response: "needs_action" })
  expect(going.getAttribute("aria-pressed")).toBe("false")
  expect(home.toasts.at(-1)!.title).toBe("Answer to “Launch party” undone")
  home.unmount()
  expect(home.listeners()).toBe(0)
})
