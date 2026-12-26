import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cleanup, waitFor, within } from "@testing-library/react"
import type { CalendarSummary } from "@audit/domain/calendar/schema"
import type { CalendarId, ProjectId } from "@audit/domain/ids"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
import { keys } from "@audit/web-core/queries"
import type { CalendarView } from "@audit/web-core/calendar/search"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { CalendarWorkspace } = await import("./calendar-workspace.tsx")

const PROJECT = "00000000-0000-4000-8000-0000000000a1" as ProjectId
const project = { id: PROJECT, key: "OPS", name: "Operations", status: "active" } as ProjectSummary
const calendar: CalendarSummary = {
  id: "00000000-0000-4000-8000-0000000000c1" as CalendarId,
  projectId: PROJECT,
  ownerUserId: null,
  teamId: null,
  name: "Operations",
  color: "#336699",
  version: 1,
}

/** Tasks of the project, each due on a day: stored at UTC midnight, as the task panel saves it. */
const due = (day: string, number: number) => ({
  id: `00000000-0000-4000-8000-00000000000${number}`,
  key: `OPS-${number}`,
  title: `Due ${day}`,
  dueAt: `${day}T00:00:00.000Z`,
  startAt: null,
  columnCategory: "todo",
  assignees: [],
})

/** Answers like the server: tasks with `from <= dueAt < to`. */
const serveTasks = (tasks: ReadonlyArray<ReturnType<typeof due>>) =>
  serveApi(({ url }) => {
    if (url.pathname === "/api/events") return Response.json([])
    if (url.pathname !== `/api/projects/${PROJECT}/calendar`) return undefined
    const from = Date.parse(url.searchParams.get("from") ?? "")
    const to = Date.parse(url.searchParams.get("to") ?? "")
    return Response.json(
      tasks.filter((task) => {
        const at = Date.parse(task.dueAt)
        return at >= from && at < to
      }),
    )
  })

const renderCalendar = (timezone: string, date: string, view: CalendarView) =>
  renderWithProviders(
    <CalendarWorkspace
      scope={{ kind: "project", projectId: PROJECT }}
      timezone={timezone}
      userId="user-1"
      location={{ date, view }}
      onLocationChange={() => {}}
    />,
    {
      seed: (queryClient) => {
        // Seeded lists stay fresh: only the events and due dates are fetched.
        queryClient.setQueryDefaults(keys.projects, { staleTime: Number.POSITIVE_INFINITY })
        queryClient.setQueryDefaults(keys.calendars, { staleTime: Number.POSITIVE_INFINITY })
        queryClient.setQueryData(keys.projects, [project])
        queryClient.setQueryData(keys.calendars, [calendar])
      },
    },
  )

/** The task titles the agenda lists under a day. */
const agendaDay = (day: string) => {
  const section = document.querySelector<HTMLElement>(`section[data-day="${day}"]`)
  return section === null ? [] : [...section.querySelectorAll("button")].map((b) => b.textContent)
}

beforeEach(() => serveApi(() => undefined))
afterEach(cleanup)

describe("task due dates on the calendar", () => {
  // West and east of UTC, as far as zones go, and a zone whose clocks change on the first day.
  const cases = [
    { zone: "America/Sao_Paulo", first: "2026-12-24" },
    { zone: "Pacific/Pago_Pago", first: "2026-12-24" },
    { zone: "Asia/Tokyo", first: "2026-12-24" },
    { zone: "Pacific/Kiritimati", first: "2026-12-24" },
    { zone: "America/New_York", first: "2026-03-08" },
    { zone: "Europe/Berlin", first: "2026-10-25" },
  ]

  for (const { zone, first } of cases) {
    test(`are on the day they are due in ${zone}, at both edges of the range`, async () => {
      const dayBefore = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10)
      // The agenda shows 30 days from `first`; the day after its last is outside.
      const last = new Date(Date.parse(`${first}T00:00:00Z`) + 29 * 86_400_000)
        .toISOString()
        .slice(0, 10)
      const after = new Date(Date.parse(`${first}T00:00:00Z`) + 30 * 86_400_000)
        .toISOString()
        .slice(0, 10)
      serveTasks([due(dayBefore, 1), due(first, 2), due(last, 3), due(after, 4)])
      await renderCalendar(zone, first, "agenda")

      await waitFor(() => expect(agendaDay(first).join()).toContain(`OPS-2 Due ${first}`))
      expect(agendaDay(last).join()).toContain(`OPS-3 Due ${last}`)
      const page = within(document.body)
      expect(page.queryByText(new RegExp(`OPS-1 `))).toBeNull()
      expect(page.queryByText(new RegExp(`OPS-4 `))).toBeNull()
    })
  }

  test("show on their own day in the day view west of UTC", async () => {
    serveTasks([due("2026-12-24", 1), due("2026-12-25", 2)])
    await renderCalendar("America/Sao_Paulo", "2026-12-24", "day")
    const page = within(document.body)
    await waitFor(() => expect(page.getByText(/OPS-1 Due 2026-12-24/)).toBeDefined())
    expect(page.queryByText(/OPS-2 /)).toBeNull()
  })
})

test("a timed event that crosses midnight shows its times, not all day", async () => {
  serveApi(({ url }) => {
    if (url.pathname === `/api/projects/${PROJECT}/calendar`) return Response.json([])
    if (url.pathname !== "/api/events") return undefined
    return Response.json([
      {
        eventId: "00000000-0000-4000-8000-0000000000e1",
        calendarId: calendar.id,
        title: "Late call",
        occurrenceStart: "2026-12-24T23:30:00.000Z",
        startsAt: "2026-12-24T23:30:00.000Z",
        endsAt: "2026-12-25T00:30:00.000Z",
        allDay: false,
        timezone: "UTC",
        rrule: null,
        isOverride: false,
        location: "",
        description: null,
        attendees: [],
        reminders: [],
        version: 1,
        createdBy: null,
        links: [],
      },
    ])
  })
  await renderCalendar("UTC", "2026-12-24", "agenda")
  await waitFor(() => expect(agendaDay("2026-12-24").join()).toContain("Late call"))
  expect(agendaDay("2026-12-24").join()).toContain("11:30 PM – 12:30 AM")
  expect(agendaDay("2026-12-24").join()).not.toContain("All day")
})
