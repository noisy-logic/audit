import { expect, type Page } from "@playwright/test"
import { CALENDAR_API, api, enableCalendar, unique } from "../helpers.ts"
import { createProject } from "../home-shared.ts"

/** A day years ahead, its own: other specs' events and tasks land elsewhere. */
export const farDay = () =>
  new Date(Date.now() + (5000 + Math.floor(Math.random() * 3000)) * 86_400_000)
    .toISOString()
    .slice(0, 10)

/** The project's calendar, once the component has made it. */
export const calendarOf = async (page: Page, projectId: string) => {
  const find = async () => {
    const listed = await api<
      ReadonlyArray<{ readonly id: string; readonly projectId?: string | null; name: string }>
    >(page.request, "GET", `${CALENDAR_API}/calendars`)
    return listed.find((calendar) => calendar.projectId === projectId)
  }
  await expect.poll(find, { message: "project calendar was not created" }).toBeDefined()
  return (await find())!
}

export const eventOn = (page: Page, calendarId: string, fields: Record<string, unknown>) =>
  api<{ readonly eventId: string }>(
    page.request,
    "POST",
    `${CALENDAR_API}/calendars/${calendarId}/events`,
    {
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees: [],
      reminders: [],
      ...fields,
    },
  )

/** Every day's column as wide as its heading, and every event inside its own day's column. */
export const columnsHold = (page: Page) =>
  page.evaluate(() => {
    const widths = (selector: string) =>
      [...document.querySelectorAll(selector)].map((element) =>
        Math.round(element.getBoundingClientRect().width),
      )
    const strays = [...document.querySelectorAll<HTMLElement>(".cal-column")].flatMap((column) => {
      const box = column.getBoundingClientRect()
      return [...column.querySelectorAll(".cal-block")]
        .map((block) => block.getBoundingClientRect())
        .filter((block) => block.right > box.right + 1 || block.left < box.left - 1)
        .map((block) => Math.round(block.width))
    })
    const body = document.querySelector(".cal-time-body")
    return {
      heads: widths(".cal-dayhead"),
      columns: widths(".cal-column"),
      cells: widths(".cal-allday-cell"),
      strays,
      sideways: body === null ? 0 : body.scrollWidth - body.clientWidth,
    }
  })

/**
 * The day columns stay as wide as their headings, and events inside them, after a switch from the
 * day to the week and after an event is saved: what reviewers saw break in Safari. Driven through
 * `page` alone, so any engine's page runs it (`engines.e2e.ts` once it lands here).
 */
export const columnsHoldThroughSwitchAndSave = async (page: Page) => {
  await enableCalendar(page.request)
  const day = farDay()
  const project = await createProject(page.request, "Columns")
  const calendar = await calendarOf(page, project.id)
  await eventOn(page, calendar.id, {
    title: unique("Column check"),
    startsAt: `${day}T08:00:00.000Z`,
    endsAt: `${day}T09:00:00.000Z`,
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=day&date=${day}`)
  await expect(page.locator(".cal-column")).toHaveCount(1)
  await page.getByText("Week", { exact: true }).click()
  await expect(page.locator(".cal-column")).toHaveCount(7)
  const held = async () => {
    const seen = await columnsHold(page)
    return (
      seen.strays.length === 0 &&
      seen.sideways === 0 &&
      seen.columns.every((width, index) => Math.abs(width - (seen.heads[index] ?? 0)) <= 1) &&
      seen.cells.every((width, index) => Math.abs(width - (seen.heads[index] ?? 0)) <= 1)
    )
  }
  await expect.poll(held).toBe(true)
  await page.getByRole("button", { name: "New event", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "New event" })
  await dialog.getByLabel("Title", { exact: true }).fill(unique("Saved in a week"))
  await dialog.locator("button[type=submit][form=event-form]").click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(held).toBe(true)
}
