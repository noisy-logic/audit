import { expect as plain, test, type Page } from "@playwright/test"
import { BASE_URL, CALENDAR_API, api, enableCalendar, paragraph, unique } from "./helpers.ts"
import { columnsHoldThroughSwitchAndSave } from "./support/calendar.ts"
import { firefoxMisfit } from "./support/engines.ts"

// The main pages in WebKit (Safari's engine) and Firefox, as the `webkit` and `firefox` projects
// run this file: each by a full load and by a click from Home, then one everyday thing on it. A
// page error, a page that stops answering, or a layout wider than the window fails it.

// A Firefox that cannot start here is skipped with the reason; in CI (GitHub Actions: `CI` alone
// is set by tools on any machine), where the browsers are the ones it installs, that is a failure
// instead: what CI installs is what runs.
const misfit = firefoxMisfit()
if (misfit !== undefined && process.env.GITHUB_ACTIONS === "true") throw new Error(misfit)
test.skip(({ browserName }) => browserName === "firefox" && misfit !== undefined, misfit)

// These runs tell whether the pages work, not how fast: a component's code comes after the page's,
// slowly on a busy machine that draws without a graphics card.
const expect = plain.configure({ timeout: 20_000 })

interface Fixture {
  readonly projectSlug: string
  readonly taskNumber: number
  readonly taskTitle: string
  readonly channelId: string
  readonly docPath: string
  readonly eventId: string
  readonly eventTitle: string
}

const setUp = async (page: Page): Promise<Fixture> => {
  await enableCalendar(page.request)
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Engines"),
  })
  const [board] = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const taskTitle = unique("Open me")
  const task = await api<{ number: number }>(
    page.request,
    "POST",
    `/api/boards/${board?.id}/tasks`,
    {
      title: taskTitle,
      description: paragraph("A task in every engine."),
    },
  )
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("engines").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Engine notes"),
  })
  type Calendars = { readonly calendars?: ReadonlyArray<{ readonly id: string }> }
  const listed = await api<Calendars | ReadonlyArray<{ readonly id: string }>>(
    page.request,
    "GET",
    `${CALENDAR_API}/calendars`,
  )
  const calendar = (
    "calendars" in listed
      ? (listed.calendars ?? [])
      : (listed as ReadonlyArray<{ readonly id: string }>)
  )[0]
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  const eventTitle = unique("Engine sync")
  const event = await api<{ eventId: string }>(
    page.request,
    "POST",
    `${CALENDAR_API}/calendars/${calendar?.id}/events`,
    {
      title: eventTitle,
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees: [],
      reminders: [],
    },
  )
  return {
    projectSlug: project.slug,
    taskNumber: task.number,
    taskTitle,
    channelId: channel.id,
    docPath: `/p/${project.slug}/docs/${doc.id}`,
    eventId: event.eventId,
    eventTitle,
  }
}

/**
 * WebKit reports a request to this server that leaving the page cancelled as "Fetch API cannot load
 * … due to access control checks": a request to its own origin has no access control, so nothing
 * failed. Any other origin's still counts.
 */
const cancelledHere = (message: string) =>
  /due to access control checks/.test(message) && message.includes(new URL(BASE_URL).host)

/** What the page's own code says when the browser cancels its requests because the page is left. */
const CUT_OFF =
  /HttpClientError|Importing a module script failed|dynamically imported module|aborted/

/** Watches a page for errors; WebKit reports a benign ResizeObserver loop as one, which is not. */
const watch = (page: Page) => {
  const errors: string[] = []
  // From the call that opens the next page until that page is there, the old one is being left.
  let leaving = false
  const goto = page.goto.bind(page)
  page.goto = async (...args) => {
    leaving = true
    try {
      return await goto(...args)
    } finally {
      leaving = false
    }
  }
  page.on("pageerror", (error) => {
    if (/ResizeObserver loop/.test(error.message) || cancelledHere(error.message)) return
    if (leaving && CUT_OFF.test(error.message)) return
    errors.push(error.message)
  })
  page.on("console", (message) => {
    if (message.type() === "error" && /call stack/i.test(message.text()))
      errors.push(message.text())
  })
  return errors
}

/** The page answers, and nothing is wider than the window. */
const settled = async (page: Page, what: string) => {
  const late = Promise.withResolvers<false>()
  const timer = setTimeout(() => late.resolve(false), 5_000)
  const answered = await Promise.race([page.evaluate(() => true), late.promise])
  clearTimeout(timer)
  expect(answered, `${what} stopped answering`).toBe(true)
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(wide, `${what} is wider than the window`).toBeLessThanOrEqual(1)
}

const primary = (page: Page) => page.getByRole("navigation", { name: "Workspace", exact: true })

test("every main page opens by load and by click, and its everyday thing works", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const errors = watch(page)
  const fixture = await setUp(page)

  const pages: ReadonlyArray<{
    readonly name: string
    readonly path: string
    /** The link in the primary navigation that leads there from Home. */
    readonly link: RegExp
    readonly ready: (page: Page) => Promise<void>
  }> = [
    {
      name: "Home",
      path: "/",
      link: /^Home/,
      ready: (at) => expect(at.getByRole("heading", { level: 1 })).toBeVisible(),
    },
    {
      name: "Inbox",
      path: "/inbox",
      link: /^Inbox/,
      ready: (at) => expect(at.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible(),
    },
    {
      name: "My tasks",
      path: "/my-tasks",
      link: /^My tasks/,
      ready: (at) => expect(at.getByRole("heading", { name: "My tasks", level: 1 })).toBeVisible(),
    },
    {
      name: "Projects",
      path: "/projects",
      link: /^Projects/,
      ready: (at) => expect(at.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible(),
    },
    {
      name: "Chat",
      path: `/c/${fixture.channelId}`,
      link: /^Chat/,
      ready: (at) => expect(at.getByRole("region", { name: /^Messages in / })).toBeVisible(),
    },
    {
      name: "Calendar",
      path: "/x/calendar/",
      link: /^Calendar/,
      ready: (at) => expect(at.locator("main").getByRole("button").first()).toBeVisible(),
    },
  ]

  for (const entry of pages) {
    await page.goto(entry.path)
    await entry.ready(page)
    await settled(page, `${entry.name} by load`)
    await page.goto("/")
    await primary(page).getByRole("link", { name: entry.link }).first().click()
    await entry.ready(page)
    await settled(page, `${entry.name} by click`)
  }

  // Open a task from its board.
  await page.goto(`/p/${fixture.projectSlug}/board`)
  await page.getByText(fixture.taskTitle).first().click()
  await expect(page.getByText("A task in every engine.")).toBeVisible()
  await settled(page, "a task")

  // Send a message.
  await page.goto(`/c/${fixture.channelId}`)
  const said = unique("Sent from this engine")
  await page.getByRole("textbox", { name: /^Message / }).click()
  await page.keyboard.type(said)
  await page.keyboard.press("Enter")
  await expect(page.getByRole("region", { name: /^Messages in / })).toContainText(said)
  await settled(page, "a sent message")

  // Type in a doc.
  await page.goto(fixture.docPath)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toBeVisible()
  await editor.click()
  const typed = unique("Typed in this engine")
  await page.keyboard.type(typed)
  await expect(editor).toContainText(typed)
  await settled(page, "a doc")

  // Open an event.
  await page.goto(`/x/calendar/?event=${fixture.eventId}`)
  await expect(
    page.getByRole("dialog").getByRole("heading", { name: fixture.eventTitle }),
  ).toBeVisible()
  await settled(page, "an event")

  expect(errors).toEqual([])
})

test("events stay in their day's column after a view switch and a save", async ({ page }) => {
  await enableCalendar(page.request)
  await columnsHoldThroughSwitchAndSave(page)
})
