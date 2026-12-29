import { expect, test, type Page } from "@playwright/test"
import { BASE_URL, CALENDAR_API, OWNER_STATE, api, enableCalendar, unique } from "./helpers.ts"

// The calendar's parts of `offline.e2e.ts`: reading a project's calendar offline, and a calendar
// whose code the browser never stored. The doc edits kept across them come with the docs screens.

interface Project {
  readonly id: string
  readonly slug: string
}

/** A project, its calendar (made a moment after the project) and an event in it this hour. */
const projectWithEvent = async (page: Page, name: string) => {
  const project = await api<Project>(page.request, "POST", "/api/projects", { name: unique(name) })
  const projectCalendar = async () => {
    const listed = await api<ReadonlyArray<{ id: string; projectId: string | null }>>(
      page.request,
      "GET",
      `${CALENDAR_API}/calendars`,
    )
    return listed.find((calendar) => calendar.projectId === project.id)
  }
  await expect.poll(projectCalendar, { message: "project calendar was not created" }).toBeDefined()
  const calendar = (await projectCalendar())!
  // The top of this hour: in the week the calendar opens on.
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  const title = unique("Offline sync")
  await api(page.request, "POST", `${CALENDAR_API}/calendars/${calendar.id}/events`, {
    title,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
    allDay: false,
    timezone: "UTC",
    rrule: null,
    location: "",
    description: null,
    attendees: [],
    reminders: [],
  })
  return { project, title }
}

/** Dialogs the page opened ("Leave site?"); none is expected. */
const recordDialogs = (page: Page) => {
  const dialogs: string[] = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type())
    void dialog.accept()
  })
  return dialogs
}

test.beforeEach(({ page }) => enableCalendar(page.request))

test("offline, a project's calendar read before opens from the board with its events", async ({
  page,
  context,
}) => {
  const { project, title } = await projectWithEvent(page, "Offline calendar")
  const dialogs = recordDialogs(page)
  await page.goto(`/p/${project.slug}/x/calendar/calendar`)
  const board = page.locator("[data-calendar-board]")
  await expect(board.getByText(title).first()).toBeVisible()
  const views = page.getByRole("navigation", { name: "Project views" })
  await views.getByRole("link", { name: "Board", exact: true }).click()
  await expect(page.getByRole("region", { name: "To do", exact: true })).toBeVisible()

  await context.setOffline(true)
  try {
    await views.getByRole("link", { name: "Calendar", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/x/calendar/calendar$`))
    await expect(board.getByText(title).first()).toBeVisible()
    await expect(views.getByRole("link", { name: "Calendar", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(page.getByRole("main").getByText("could not load")).toHaveCount(0)
  } finally {
    await context.setOffline(false)
  }
  expect(dialogs).toEqual([])
})

test("offline, a calendar the browser never stored says so and opens once back", async ({
  browser,
}) => {
  // Without the service worker no page is stored, whatever the browser had time to download.
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: OWNER_STATE,
    serviceWorkers: "block",
  })
  try {
    const page = await context.newPage()
    const { project, title } = await projectWithEvent(page, "Never stored")
    const dialogs = recordDialogs(page)
    // The board first: the project itself is known, only the calendar's view code is missing.
    await page.goto(`/p/${project.slug}/board`)
    const views = page.getByRole("navigation", { name: "Project views" })
    await expect(page.getByRole("region", { name: "To do", exact: true })).toBeVisible()
    const calendar = views.getByRole("link", { name: "Calendar", exact: true })
    await expect(calendar).toBeVisible()
    await context.setOffline(true)
    await calendar.click()
    await expect(
      page.getByRole("main").getByText("This page is not available offline."),
    ).toBeVisible()
    await context.setOffline(false)
    const board = page.locator("[data-calendar-board]")
    await expect(board).toBeVisible({ timeout: 20_000 })
    await expect(board.getByText(title).first()).toBeVisible()
    expect(dialogs).toEqual([])
  } finally {
    await context.close()
  }
})

test("the network drops while the calendar's code is on its way: its entry stays, and it opens once back", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: OWNER_STATE,
    serviceWorkers: "block",
  })
  try {
    const page = await context.newPage()
    const { project, title } = await projectWithEvent(page, "On its way")
    const dropped = Promise.withResolvers<void>()
    await page.route("**/components/calendar/**/web.js*", async (route) => {
      await dropped.promise
      await route.abort("internetdisconnected").catch(() => {})
    })
    await page.goto(`/p/${project.slug}/board`)
    const calendar = page
      .getByRole("navigation", { name: "Project views" })
      .getByRole("link", { name: "Calendar", exact: true })
    await expect(calendar).toBeVisible()
    await context.setOffline(true)
    const failed = page.waitForEvent("console", (message) =>
      message.text().startsWith("Component calendar did not load"),
    )
    dropped.resolve()
    await failed
    await calendar.click()
    await expect(
      page.getByRole("main").getByText("This page is not available offline."),
    ).toBeVisible()
    await page.unrouteAll({ behavior: "ignoreErrors" })
    await context.setOffline(false)
    const board = page.locator("[data-calendar-board]")
    await expect(board).toBeVisible({ timeout: 20_000 })
    await expect(board.getByText(title).first()).toBeVisible()
  } finally {
    await context.close()
  }
})

test("the network drops while parts of the page are on their way: the page stays, and they come once back", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: OWNER_STATE,
    serviceWorkers: "block",
  })
  try {
    const page = await context.newPage()
    const { project } = await projectWithEvent(page, "Parts on their way")
    // Every script asked for once the board shows is held, then lost with the network.
    const dropped = Promise.withResolvers<void>()
    const lost: Array<string> = []
    let drawn = false
    await page.route("**/assets/*.js", async (route) => {
      if (!drawn) return route.fallback()
      lost.push(route.request().url())
      await dropped.promise
      await route.abort("internetdisconnected").catch(() => {})
    })
    await page.goto(`/p/${project.slug}/board`, { waitUntil: "commit" })
    const column = page.getByRole("region", { name: "To do", exact: true })
    await expect(column).toBeVisible()
    drawn = true
    await expect.poll(() => lost.length).toBeGreaterThan(0)
    await context.setOffline(true)
    dropped.resolve()
    // Long enough for the failed scripts to have been told.
    await page.waitForTimeout(1_000)
    await expect(column).toBeVisible()
    await expect(page.getByText("This page is not available offline.")).toHaveCount(0)

    await page.unrouteAll({ behavior: "ignoreErrors" })
    const back = page.waitForResponse((response) => lost.includes(response.url()) && response.ok())
    await context.setOffline(false)
    await back
    await expect(column).toBeVisible()
  } finally {
    await context.close()
  }
})
