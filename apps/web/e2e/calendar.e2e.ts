import { expect, test, type Locator, type Page } from "@playwright/test"
import { CALENDAR_API, anotherMember, api, enableCalendar, newMember, unique } from "./helpers.ts"
import { createProject, createTask, searchable } from "./home-shared.ts"
import { calendarOf, columnsHold, eventOn, farDay } from "./support/calendar.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface CalendarSummary {
  readonly id: string
  readonly projectId?: string | null
}
interface CalendarList {
  readonly calendars?: ReadonlyArray<CalendarSummary>
}

// A fresh workspace has the calendar installed but off.
test.beforeEach(({ page }) => enableCalendar(page.request))

test("editing a recurring event for all occurrences shows the new title", async ({ page }) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Calendar project"),
  })

  // The project's calendar is made by the calendar component when it hears of the project, a
  // moment after the project is.
  const projectCalendar = async () => {
    const listed = await api<CalendarList | ReadonlyArray<CalendarSummary>>(
      page.request,
      "GET",
      `${CALENDAR_API}/calendars`,
    )
    const calendars = Array.isArray(listed) ? listed : ((listed as CalendarList).calendars ?? [])
    return calendars.find((c) => c.projectId === project.id)
  }
  await expect.poll(projectCalendar, { message: "project calendar was not created" }).toBeDefined()
  const calendar = (await projectCalendar())!

  // Start at the top of the current hour so the first occurrence sits in the visible week.
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  const end = new Date(start.getTime() + 60 * 60 * 1000)
  const title = unique("Weekly sync")
  await api(page.request, "POST", `${CALENDAR_API}/calendars/${calendar.id}/events`, {
    title,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    allDay: false,
    timezone: "UTC",
    rrule: "FREQ=WEEKLY",
    location: "",
    description: null,
    attendees: [],
    reminders: [],
  })

  await page.goto(`/x/calendar/?project=${project.slug}`)
  await page.getByText(title).first().click()
  // The event opens in its details sheet; editing is one step further.
  await page.getByRole("dialog").getByRole("button", { name: "Edit", exact: true }).click()

  await expect(page.getByRole("heading", { name: "Edit event", exact: true })).toBeVisible()
  const renamed = `${title} (moved)`
  const titleField = page.getByLabel("Title", { exact: true })
  await titleField.fill(renamed)
  await page.getByRole("button", { name: "Save", exact: true }).click()

  await expect(
    page.getByRole("heading", { name: "Edit recurring event", exact: true }),
  ).toBeVisible()
  await page.getByRole("button", { name: "All occurrences" }).click()

  await expect(page.getByText(renamed).first()).toBeVisible()
})

test("the calendar follows the dark theme from the account menu", async ({ page }) => {
  await page.goto("/")
  await page
    .getByRole("button", { name: /Olivia Owner/ })
    .first()
    .click()
  // The theme is a submenu of the account menu.
  await page.getByRole("menuitem", { name: "Theme" }).click()
  await page.getByRole("menuitemradio", { name: "Dark", exact: true }).click()
  await expect(page.locator("html")).toHaveClass(/\bdark\b/)

  await page.goto("/x/calendar/")
  const wrapper = page.locator("[data-calendar-board]").first()
  await expect(wrapper).toBeVisible()

  // The wrapper itself is transparent: the first painted element inside it carries the surface.
  const { painted, tokenBackground } = await wrapper.evaluate((element) => {
    const transparent = new Set(["rgba(0, 0, 0, 0)", "transparent"])
    const surface = [element, ...element.querySelectorAll("*")].find(
      (candidate) => !transparent.has(getComputedStyle(candidate).backgroundColor),
    )
    const probe = document.createElement("div")
    probe.style.backgroundColor = "var(--surface)"
    document.body.append(probe)
    const resolved = getComputedStyle(probe).backgroundColor
    probe.remove()
    return {
      painted: surface === undefined ? "" : getComputedStyle(surface).backgroundColor,
      tokenBackground: resolved,
    }
  })
  expect(painted).toBe(tokenBackground)
  expect(painted).not.toBe("rgb(255, 255, 255)")
})

test("the calendar board is built once, after its calendars load", async ({ page }) => {
  const listed = await api<CalendarList | ReadonlyArray<CalendarSummary>>(
    page.request,
    "GET",
    `${CALENDAR_API}/calendars`,
  )
  const calendars = Array.isArray(listed) ? listed : ((listed as CalendarList).calendars ?? [])
  const calendar = calendars[0]
  if (calendar === undefined) throw new Error("no calendar for the owner")
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  const title = unique("Board event")
  await api(page.request, "POST", `${CALENDAR_API}/calendars/${calendar.id}/events`, {
    title,
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
    allDay: false,
    timezone: "UTC",
    rrule: null,
    location: "",
    description: null,
    attendees: [],
    reminders: [],
  })

  // Count calendar boards added to and removed from the page.
  await page.addInitScript(() => {
    const boards = { built: 0, torn: 0 }
    Object.assign(window, { boards })
    const isBoard = (node: Node) =>
      node instanceof HTMLElement && node.hasAttribute("data-calendar-board")
    new MutationObserver((records) => {
      for (const record of records) {
        boards.built += [...record.addedNodes].filter(isBoard).length
        boards.torn += [...record.removedNodes].filter(isBoard).length
      }
    }).observe(document, { childList: true, subtree: true })
  })
  // Answer the calendar list only after the events: a board mounted before its calendars
  // arrive is then always on screen, and rebuilt, by the time they do.
  const eventsAnswered = page.waitForResponse(
    (response) => new URL(response.url()).pathname === `${CALENDAR_API}/events`,
  )
  await page.route("**/api/components/calendar/calendars", async (route) => {
    await eventsAnswered
    await route.continue()
  })

  await page.goto("/x/calendar/")
  // Events reach the board only once the calendars are known, so the final board is in place.
  // Attached, not visible: earlier runs' events share the hour and can squeeze this chip's text.
  await expect(page.locator("[data-calendar-board]").getByText(title).first()).toBeAttached()
  expect(await page.evaluate(() => Reflect.get(window, "boards"))).toEqual({ built: 1, torn: 0 })
})

test("an event link opens the event dialog on the calendar", async ({ page }) => {
  const listed = await api<CalendarList | ReadonlyArray<CalendarSummary>>(
    page.request,
    "GET",
    `${CALENDAR_API}/calendars`,
  )
  const calendars = Array.isArray(listed) ? listed : ((listed as CalendarList).calendars ?? [])
  const calendar = calendars[0]
  if (calendar === undefined) throw new Error("no calendar for the owner")

  const linkedTitle = unique("Linked event")
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  const event = await api<{ readonly eventId: string }>(
    page.request,
    "POST",
    `${CALENDAR_API}/calendars/${calendar.id}/events`,
    {
      title: linkedTitle,
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees: [],
      reminders: [],
    },
  )

  await page.goto(`/x/calendar/?event=${event.eventId}`)
  // The link opens the event in its details sheet.
  await expect(page.getByRole("dialog").getByRole("heading", { name: linkedTitle })).toBeVisible()
})

/** Holds a finger on an element long enough to open its context menu, then lifts it. */
const longPress = async (page: Page, target: Locator) => {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (box === null) throw new Error("nothing to press")
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  // A raw touch skips the checks of `tap`: a closing dialog's backdrop may still cover the target,
  // or the toast of the action before (Link copied, 5 s) when the event is in the bottom row.
  await expect
    .poll(
      () =>
        target.evaluate(
          (element, { x, y }) => element.contains(document.elementFromPoint(x, y)),
          point,
        ),
      { timeout: 10_000 },
    )
    .toBe(true)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] })
  await expect(page.getByRole("menu")).toBeVisible()
  // Longer than a second: lifting the finger used to click the backdrop and close the menu.
  await page.waitForTimeout(700)
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await cdp.detach()
}

test.describe("the event menu acts on the event, not the grid behind it", () => {
  test.use({ hasTouch: true })

  for (const view of ["month", "week", "day"] as const) {
    test(`Copy link and Open in ${view} view, by mouse and by touch`, async ({ page }) => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
      // A project brings a calendar.
      await api(page.request, "POST", "/api/projects", {
        name: unique("Event menu"),
      })
      const listed = await api<CalendarList | ReadonlyArray<CalendarSummary>>(
        page.request,
        "GET",
        `${CALENDAR_API}/calendars`,
      )
      const calendars = Array.isArray(listed) ? listed : ((listed as CalendarList).calendars ?? [])
      const calendar = calendars[0]
      if (calendar === undefined) throw new Error("no calendar for the owner")
      // A day with nothing else on it: a full one hides events behind "+2 more". Early in its month:
      // the last weeks lie under the message that says the link is copied.
      const month = new Date(Date.now() + (400 + Math.floor(Math.random() * 3000)) * 86_400_000)
        .toISOString()
        .slice(0, 7)
      const date = `${month}-09`
      const title = unique(`Menu ${view}`)
      const event = await api<{ readonly eventId: string }>(
        page.request,
        "POST",
        `${CALENDAR_API}/calendars/${calendar.id}/events`,
        {
          title,
          startsAt: `${date}T12:00:00.000Z`,
          endsAt: `${date}T13:00:00.000Z`,
          allDay: false,
          timezone: "UTC",
          rrule: null,
          location: "",
          description: null,
          attendees: [],
          reminders: [],
        },
      )

      await page.goto(`/x/calendar/?view=${view}&date=${date}`)
      const chip = page
        .locator("[data-calendar-board]")
        .getByRole("button", { name: new RegExp(`(^| )${title}, `) })
      const newEvent = page.getByRole("heading", { name: "New event", exact: true })
      const details = page.getByRole("dialog").getByRole("heading", { name: title })
      const copied = () => page.evaluate(() => navigator.clipboard.readText())

      // Mouse: a click on a menu item used to reach the grid and open New event.
      await chip.click({ button: "right" })
      await page.getByRole("menuitem", { name: "Copy link", exact: true }).click()
      await expect.poll(copied).toContain(`/x/calendar/event/${event.eventId}`)
      await chip.click({ button: "right" })
      await page.getByRole("menuitem", { name: "Open", exact: true }).click()
      await expect(details).toBeVisible()
      await expect(newEvent).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(details).toHaveCount(0)

      // Touch: a long press opens the menu (and nothing else); taps run its items.
      await page.evaluate(() => navigator.clipboard.writeText(""))
      await longPress(page, chip)
      const copyItem = page.getByRole("menuitem", { name: "Copy link", exact: true })
      await expect(copyItem).toBeVisible()
      await expect(details).toHaveCount(0)
      await copyItem.tap()
      await expect.poll(copied).toContain(`/x/calendar/event/${event.eventId}`)
      await expect(newEvent).toHaveCount(0)
      await longPress(page, chip)
      await page.getByRole("menuitem", { name: "Open", exact: true }).tap()
      await expect(details).toBeVisible()
      await expect(newEvent).toHaveCount(0)
    })
  }
})

test("a new event from ?new=1 starts in Title; the attendee list keeps the active option in view", async ({
  page,
}) => {
  // A project brings a calendar to add the event to.
  await api(page.request, "POST", "/api/projects", {
    name: unique("New event"),
  })
  const stamp = Date.now().toString(36)
  for (let n = 0; n < 12; n++) {
    await api(page.request, "POST", "/api/teams", {
      name: `Pick ${stamp} ${String(n).padStart(2, "0")}`,
      slug: `pick-${stamp}-${n}`,
    })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/x/calendar/?new=1")
  const dialog = page.getByRole("dialog")
  const title = dialog.getByRole("textbox", { name: "Title", exact: true })
  await expect(title).toBeFocused()
  // The address forgets the request, so a reload does not open a second dialog.
  await expect(page).not.toHaveURL(/new=/)
  // Save and Cancel stay in view however long the form is.
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeInViewport({
    ratio: 1,
  })

  // The time list opens with the start time at its top; typing shows the first match at the top.
  const start = dialog.getByRole("combobox", { name: "Start time", exact: true })
  // Not the default, the next half hour: late in the evening the list ends before it is at the top.
  await start.fill("9:00 AM")
  await start.press("Tab")
  const startValue = await start.inputValue()
  await start.click()
  const times = dialog.getByRole("listbox", { name: "Start time", exact: true })
  const topOption = async () =>
    times.evaluate((list) => {
      const top = list.getBoundingClientRect().top
      return [...list.querySelectorAll("[role='option']")].find(
        (option) => option.getBoundingClientRect().bottom > top + 2,
      )?.textContent
    })
  expect(await topOption()).toBe(startValue)
  await start.fill("1")
  await expect(times.getByRole("option").first()).toHaveText(/^1/)
  expect(await topOption()).toBe(await times.getByRole("option").first().textContent())
  // A time that is not one is refused out loud, and the field keeps its time.
  await start.fill("99:99")
  await start.press("Tab")
  await expect(page.getByText(`“99:99” is not a time; it stays ${startValue}.`)).toBeVisible()
  await expect(start).toHaveValue(startValue)
  await title.focus()

  // Our own check, not the browser's: the error sits under Title, which takes focus.
  await dialog.getByRole("button", { name: "Save", exact: true }).click()
  await expect(dialog.getByText("Add a title.")).toBeVisible()
  await expect(title).toBeFocused()
  await expect(title).toHaveAttribute("aria-invalid", "true")

  const attendees = dialog.getByRole("combobox", { name: "Attendees" })
  await attendees.fill(`Pick ${stamp}`)
  // The kit's list highlights nothing until the first arrow, which takes the first option.
  for (let n = 0; n < 10; n++) await attendees.press("ArrowDown")
  const activeId = await attendees.getAttribute("aria-activedescendant")
  expect(activeId).not.toBeNull()
  const active = page.locator(`[id="${activeId}"]`)
  await expect(active).toHaveText(new RegExp(`Pick ${stamp} 09`))
  await expect(active).toBeInViewport({ ratio: 1 })
})

test("the title and the agenda's toolbar fit on one row at 1440 px, with the calendar list open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/x/calendar/?view=agenda&date=2026-12-24")
  const today = page.getByRole("button", { name: "Today", exact: true })
  const create = page.getByRole("button", { name: "New event", exact: true })
  await expect(create).toBeVisible()
  if ((await page.getByRole("button", { name: "Show calendars" }).count()) > 0) {
    await page.getByRole("button", { name: "Show calendars" }).click()
  }
  await expect(page.getByRole("button", { name: "Hide calendars" })).toBeVisible()
  const middle = async (element: typeof today) => {
    const box = await element.boundingBox()
    return box === null ? -1 : box.y + box.height / 2
  }
  const title = page.getByRole("heading", { level: 1, name: "Calendar", exact: true })
  expect(Math.abs((await middle(today)) - (await middle(create)))).toBeLessThan(4)
  expect(Math.abs((await middle(title)) - (await middle(today)))).toBeLessThan(4)
})

test("under forced colours the event form's date buttons keep an edge", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" })
  await page.goto("/x/calendar/?view=agenda&date=2026-12-24")
  await page.getByRole("button", { name: "New event", exact: true }).click()
  const start = page.getByRole("button", { name: /^Start date, / })
  await expect(start).toBeVisible()
  await expect(start).toHaveCSS("outline-style", "solid")
  await expect(page.getByRole("button", { name: /^End date, / })).toHaveCSS(
    "outline-style",
    "solid",
  )
})

test("Go to a date moves the calendar to a date typed, or to the day picked in its month", async ({
  page,
}) => {
  await page.goto("/x/calendar/?view=day&date=2026-12-24")
  const go = page.getByRole("button", { name: "Go to a date", exact: true })
  await go.click()
  // Its field takes a date typed, for one far away; one that is not a date says so.
  const field = page.getByRole("textbox", { name: "Date", exact: true })
  await expect(field).toBeFocused()
  await field.fill("someday")
  await field.press("Enter")
  await expect(page.getByText("“someday” is not a date.")).toBeVisible()
  await field.fill("2031-03-03")
  await field.press("Enter")
  await expect(page).toHaveURL(/[?&]date=2031-03-03(&|$)/)
  await expect(go).toBeFocused()

  // The month opens on the day shown; the arrows move a day and Enter picks it.
  await go.click()
  await page.keyboard.press("Tab")
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/[?&]date=2031-03-04(&|$)/)
  await expect(go).toBeFocused()
})

test("a project's calendar keeps its view and its day in the address", async ({ page }) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Calendar address"),
  })
  await page.goto(`/p/${project.slug}/x/calendar/calendar`)
  const board = page.locator("[data-calendar-board]")
  await expect(board).toBeVisible()
  await page.locator("body").press("m")
  await expect(page).toHaveURL(/[?&]view=month(&|$)/)
  await page.getByRole("button", { name: "Next", exact: true }).click()
  await expect(page).toHaveURL(/[?&]date=\d{4}-\d{2}-\d{2}(&|$)/)
  const range = await page.locator(".cal-range").textContent()
  const address = page.url()
  await page.reload()
  await expect(board).toHaveAttribute("data-view", "month")
  await expect(page.locator(".cal-range")).toHaveText(range ?? "")
  expect(page.url()).toBe(address)
})

test("a project's calendar is one of its views, with the project's breadcrumb and switcher", async ({
  page,
}) => {
  const [first, second] = await Promise.all(
    ["Calendar view one", "Calendar view two"].map((name) =>
      api<ProjectDetail & { name: string }>(page.request, "POST", "/api/projects", {
        name: unique(name),
      }),
    ),
  )
  await page.goto(`/p/${first!.slug}/board`)
  const views = page.getByRole("navigation", { name: "Project views" })
  await views.getByRole("link", { name: "Calendar", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${first!.slug}/x/calendar/calendar$`))
  await expect(page.locator("[data-calendar-board]")).toBeVisible()
  await expect(views.getByRole("link", { name: "Calendar", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs.getByRole("link", { name: first!.name })).toBeVisible()
  await expect(crumbs).toContainText("Calendar")
  await crumbs.getByRole("button", { name: "Switch project" }).click()
  await page.getByRole("link", { name: second!.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${second!.slug}/x/calendar/calendar$`))
  await expect(crumbs.getByRole("link", { name: second!.name })).toBeVisible()
})

test("home lists the invitations waiting; an answer keeps the focus, says so and can be undone", async ({
  page,
  browser,
}) => {
  const me = await api<{ userId: string }>(page.request, "GET", "/api/me")
  const someone = await anotherMember(page, browser)
  const title = unique("Home invite")
  try {
    const calendar = await api<{ id: string }>(
      someone.page.request,
      "POST",
      `${CALENDAR_API}/calendars`,
      { name: unique("Someone's"), color: "#336699", teamId: null },
    )
    // Soon, so it is among the first invitations home shows.
    const start = new Date(Date.now() + 3_600_000)
    await api(someone.page.request, "POST", `${CALENDAR_API}/calendars/${calendar.id}/events`, {
      title,
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees: [{ principalType: "user", principalId: me.userId }],
      reminders: [],
    })
  } finally {
    await someone.context.close()
  }

  await page.goto("/")
  const section = page.getByRole("region", { name: "Your events" })
  await expect(section.getByRole("heading", { name: "Your events", level: 2 })).toBeVisible()
  await expect(section.getByRole("link", { name: "Calendar" }).first()).toHaveAttribute(
    "href",
    "/x/calendar",
  )
  await expect(section.getByRole("heading", { name: "Invitations", level: 3 })).toBeVisible()
  const answers = section.getByRole("group", { name: `Your answer to “${title}”` })
  const going = answers.getByRole("button", { name: "Going", exact: true })
  await going.focus()
  await page.keyboard.press("Enter")
  await expect(going).toHaveAttribute("aria-pressed", "true")
  await expect(going).toBeFocused()
  await expect(page.getByText(`Going: “${title}”`)).toBeVisible()
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(going).toHaveAttribute("aria-pressed", "false")
  // The answer can also be given on the event.
  await section.getByRole("link", { name: title }).click()
  await expect(page).toHaveURL(/\/x\/calendar\/event\//)
  await expect(page.getByRole("main")).toContainText(title)
})

// From everyday-flows.e2e.ts, whose other parts wait for their screens.
test("a click on an empty month cell starts an event on that day", async ({ page }) => {
  await page.goto("/x/calendar/?view=month")
  await expect(page.getByRole("button", { name: "New event" }).first()).toBeVisible()
  await page.locator("body").press("m")
  const day = page.getByRole("group", { name: /15/ }).first()
  await expect(day).toBeVisible()
  const box = await day.boundingBox()
  if (box === null) throw new Error("no day")
  // Below the day number, clear of the next week (rows share the height, so a cell may be cut).
  await page.mouse.click(box.x + box.width / 2, box.y + 40)
  const dialog = page.getByRole("dialog", { name: "New event" })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel("Title", { exact: true })).toBeFocused()
  // The start date field shows the day in the reader's language, e.g. "Dec 15, 2026".
  await expect(dialog.locator("#event-start-date")).toContainText(/\b15\b/)
})

test("an event without access says so, and opens nothing", async ({ page, browser }) => {
  const calendar = await api<{ id: string }>(page.request, "POST", `${CALENDAR_API}/calendars`, {
    name: unique("Flows private"),
    color: "#336699",
    teamId: null,
  })
  const event = await api<{ eventId: string }>(
    page.request,
    "POST",
    `${CALENDAR_API}/calendars/${calendar.id}/events`,
    {
      title: unique("Flows hidden event"),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 90_000_000).toISOString(),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees: [],
      reminders: [],
    },
  )
  const member = await newMember(page, browser, "Outsider")
  try {
    await member.page.goto(`/x/calendar/?event=${event.eventId}`)
    await expect(member.page.getByText("Event not found")).toHaveCount(1)
    await expect(member.page.getByRole("dialog")).toHaveCount(0)
    // Restricted items never show their title to someone without access.
    await expect(member.page.getByText("Flows hidden event", { exact: false })).toHaveCount(0)
  } finally {
    await member.context.close()
  }
})

test("the New event dialog creates the event", async ({ page }) => {
  const eventTitle = unique("Dialog event")
  await page.goto("/x/calendar/?new=1&view=agenda")
  const eventDialog = page.getByRole("dialog")
  await eventDialog.getByLabel("Title", { exact: true }).fill(eventTitle)
  await eventDialog.locator("button[type=submit][form=event-form]").click()
  await expect(eventDialog).toBeHidden()
  await expect(page.getByText(eventTitle).first()).toBeVisible()
})

test("a crowded week keeps its hours in view: a day's tasks fold into one chip, title first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  // Within the year the task list answers for, on a day of its own.
  const day = new Date(Date.now() + (200 + Math.floor(Math.random() * 150)) * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const project = await createProject(page.request, "Crowded")
  const calendar = await calendarOf(page, project.id)
  for (let n = 1; n <= 12; n++) {
    await createTask(page.request, project, `Crowded task ${String(n).padStart(2, "0")}`, {
      dueAt: `${day}T00:00:00.000Z`,
    })
  }
  for (const title of ["Offsite", "Audit week", "Freeze", "Holiday"]) {
    await eventOn(page, calendar.id, {
      title,
      allDay: true,
      startsAt: `${day}T00:00:00.000Z`,
      endsAt: new Date(Date.parse(day) + 86_400_000).toISOString(),
    })
  }
  const timed = unique("Planning")
  await eventOn(page, calendar.id, {
    title: timed,
    startsAt: `${day}T10:00:00.000Z`,
    endsAt: `${day}T11:00:00.000Z`,
  })

  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=week&date=${day}`)
  const board = page.locator("[data-calendar-board]")
  // Three lanes and "+N more" at most: the hours start well inside the window.
  const due = board.getByRole("button", { name: /^12 tasks due, / })
  await expect(due).toBeVisible()
  await expect(board.getByRole("button", { name: /^\+\d more, / })).toBeVisible()
  const allDay = await page.locator(".cal-allday").boundingBox()
  expect(allDay?.height ?? 999).toBeLessThan(130)
  const hours = await page.locator(".cal-time-body").boundingBox()
  expect(hours?.y ?? 999).toBeLessThan(450)
  expect(await columnsHold(page)).toMatchObject({ strays: [], sideways: 0 })

  // The chip opens that day's tasks, each by its title, then its short ref inside the project.
  await due.click()
  const list = page.getByRole("dialog")
  const rows = list.getByRole("button")
  await expect(rows).toHaveCount(12)
  await expect(rows.first()).toHaveAccessibleName(/^due, Crowded task 01, #\d+, /)
  await expect(rows.first().locator(".cal-chip-ref")).toHaveText(/^#\d+$/)
  await page.keyboard.press("Escape")
  await expect(list).toHaveCount(0)
  await expect(due).toBeFocused()

  // Where projects mix the ref names the project, after the title.
  await page.goto(`/x/calendar/?view=week&date=${day}`)
  await page
    .locator("[data-calendar-board]")
    .getByRole("button", { name: /^12 tasks due, / })
    .click()
  await expect(page.getByRole("dialog").locator(".cal-chip-ref").first()).toHaveText(
    new RegExp(`^${project.slug}#\\d+$`),
  )
  await page.keyboard.press("Escape")

  // The agenda: events first, the day's tasks one row that opens.
  await page.goto(`/x/calendar/?view=agenda&date=${day}`)
  const agendaDay = page.getByRole("region", { name: new RegExp(day.slice(0, 4)) }).first()
  const agendaRows = agendaDay.locator(".cal-agenda-row")
  await expect(agendaRows.last()).toHaveText(/12 tasks due/)
  await expect(agendaRows.first()).not.toHaveText(/due/)
  await agendaRows.last().click()
  await expect(agendaRows.last()).toHaveAccessibleName(/^due, Crowded task 12/)
  await expect(agendaDay.locator(".cal-agenda-sub li")).toHaveCount(12)
})

test("the board is one Tab stop: arrows move, Alt+arrows move the event and focus follows it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const day = farDay()
  const project = await createProject(page.request, "Keys")
  const calendar = await calendarOf(page, project.id)
  const title = unique("Keyboard sync")
  await eventOn(page, calendar.id, {
    title,
    startsAt: `${day}T10:00:00.000Z`,
    endsAt: `${day}T11:00:00.000Z`,
  })
  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=week&date=${day}`)
  const board = page.locator("[data-calendar-board]")
  const event = board.getByRole("button", { name: new RegExp(`(^| )${title}, `) })
  await expect(event).toBeVisible()
  await expect(board.locator("[data-nav][tabindex='0']")).toHaveCount(1)
  await expect(board.locator("button:not([tabindex='-1'])")).toHaveCount(1)

  // In from the list beside it, to the first day; along the days, down into the event.
  await page.getByRole("button", { name: "Calendar keys", exact: true }).focus()
  await page.keyboard.press("Tab")
  await expect(board.locator(".cal-dayhead").first()).toBeFocused()
  const column = await board
    .locator(".cal-dayhead-number")
    .evaluateAll(
      (numbers, wanted) => numbers.findIndex((number) => number.textContent === wanted),
      String(Number(day.slice(8))),
    )
  for (let n = 0; n < column; n++) await page.keyboard.press("ArrowRight")
  await page.keyboard.press("ArrowDown")
  await expect(event).toBeFocused()
  await expect(event).toHaveAttribute("aria-keyshortcuts", /Alt\+ArrowDown/)
  await expect(event).toHaveAccessibleDescription(/Alt with an arrow moves the event/)
  // Its name says its day as well as its time.
  await expect(event).toHaveAccessibleName(
    new RegExp(`${Number(day.slice(8))}, ${day.slice(0, 4)}$`),
  )

  // Alt+Down: 15 minutes later; focus stays on it where it lands, and the move is said.
  const before = await event.getAttribute("aria-label")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(event).not.toHaveAttribute("aria-label", before ?? "")
  await expect(event).toBeFocused()
  await expect(page.getByText(/^Moved to /)).toBeAttached()

  // Deleted from its sheet: focus comes back to the board, not to the page.
  await page.keyboard.press("Enter")
  const sheet = page.getByRole("dialog")
  await sheet.getByRole("button", { name: "Delete", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click()
  await expect(event).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.activeElement?.closest("[data-calendar-board]") !== null ||
          document.activeElement?.hasAttribute("data-new-event") === true,
      ),
    )
    .toBe(true)
})

test("an event keeps its element, and the focus its panel gave back, when the events are read again", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const day = farDay()
  const project = await createProject(page.request, "Refetch")
  const calendar = await calendarOf(page, project.id)
  const title = unique("Kept event")
  await eventOn(page, calendar.id, {
    title,
    startsAt: `${day}T10:00:00.000Z`,
    endsAt: `${day}T11:00:00.000Z`,
  })
  // The agenda: a click there leaves the focus on the event, as a click on a button does.
  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=agenda&date=${day}`)
  const board = page.locator("[data-calendar-board]")
  const event = board.getByRole("button").filter({ hasText: title })
  await event.click()
  const sheet = page.getByRole("dialog")
  await expect(sheet.getByRole("heading", { name: title })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(sheet).toBeHidden()
  await expect(event).toBeFocused()
  // Marks this element: one drawn anew in its place would not carry the mark.
  await event.evaluate((element) => element.setAttribute("data-marked", ""))

  // An event made elsewhere on the same day: the calendar reads its events again.
  const other = unique("Other event")
  await eventOn(page, calendar.id, {
    title: other,
    startsAt: `${day}T14:00:00.000Z`,
    endsAt: `${day}T15:00:00.000Z`,
  })
  await expect(board.getByRole("button").filter({ hasText: other })).toBeVisible()
  await expect(board.locator("[data-marked]")).toBeFocused()

  // The week: a press there is the drag's, yet a plain click gives the event focus as well, without
  // a ring, so the panel gives it back on closing and the keys go on from it.
  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=week&date=${day}`)
  const block = page.locator("[data-calendar-board]").getByRole("button", {
    name: new RegExp(`(^| )${title}, `),
  })
  await block.click()
  await expect(sheet.getByRole("heading", { name: title })).toBeVisible()
  // Closed with the mouse: a key would make any focus show its ring.
  await sheet.getByRole("button", { name: "Close" }).click()
  await expect(sheet).toBeHidden()
  await expect(block).toBeFocused()
  expect(await block.evaluate((element) => element.matches(":focus-visible"))).toBe(false)
  await page.keyboard.press("ArrowRight")
  await expect(block).not.toBeFocused()
})

test("an hour across midnight is timed in the week and the agenda, never all day", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const day = farDay()
  const project = await createProject(page.request, "Midnight")
  const calendar = await calendarOf(page, project.id)
  const title = unique("Late panel")
  const next = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10)
  await eventOn(page, calendar.id, {
    title,
    startsAt: `${day}T23:15:00.000Z`,
    endsAt: `${next}T00:15:00.000Z`,
  })
  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=week&date=${day}`)
  const board = page.locator("[data-calendar-board]")
  await expect(board.locator(".cal-block").filter({ hasText: title }).first()).toBeVisible()
  await expect(board.locator(".cal-allday-row").filter({ hasText: title })).toHaveCount(0)
  await page.goto(`/p/${project.slug}/x/calendar/calendar?view=agenda&date=${day}`)
  const row = page.locator(".cal-agenda-row").filter({ hasText: title }).first()
  await expect(row).toBeVisible()
  await expect(row.locator(".cal-agenda-time")).not.toHaveText("All day")
})

test("a new event starts on the hour, asks before what was typed goes, its date picker by keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await createProject(page.request, "Draft")
  await page.goto("/x/calendar/?view=week")
  await expect(page.locator("[data-calendar-board]")).toBeVisible()
  await page.locator("body").press("c")
  const dialog = page.getByRole("dialog", { name: "New event" })
  await expect(dialog.getByRole("combobox", { name: "Start time", exact: true })).toHaveValue(
    /:00\s?(AM|PM)?$/,
  )
  const title = unique("Kept draft")
  await dialog.getByLabel("Title", { exact: true }).fill(title)

  // The date picker opens on the chosen day; Tab goes round inside it; Escape returns.
  const startDate = dialog.locator("#event-start-date")
  await startDate.click()
  const chosen = page.locator("[role='grid'] button[aria-pressed='true']")
  await expect(chosen).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(page.getByRole("button", { name: "Previous month" })).toBeFocused()
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  await expect(chosen).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(startDate).toBeFocused()

  // Escape with something typed asks first; Cancel keeps the form as it was.
  await page.keyboard.press("Escape")
  const ask = page.getByRole("alertdialog", { name: "Discard changes?" })
  await expect(ask).toBeVisible()
  await ask.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue(title)
  // Discarded, the next New event starts empty.
  await page.keyboard.press("Escape")
  await ask.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByRole("button", { name: "New event", exact: true }).click()
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("")
  await dialog.getByLabel("Title", { exact: true }).fill(title)
  await dialog.locator("button[type=submit][form=event-form]").click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/^Event added, /)).toBeVisible()
  // Saved, the next one starts empty.
  await page.getByRole("button", { name: "New event", exact: true }).click()
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("")
})

test("short of room: the list is a sheet, the arrows a row of their own; chips keep their edges", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.goto("/x/calendar/?view=week")
  await expect(page.locator("[data-calendar-board]")).toBeVisible()
  // The events lead: no list above or beside them until asked for.
  await expect(page.getByRole("navigation", { name: "Calendars" })).toHaveCount(0)
  await page.getByRole("button", { name: "Show calendars" }).click()
  const sheet = page.getByRole("dialog", { name: "Calendars" })
  await expect(sheet.getByRole("navigation", { name: "Calendars" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)

  for (const width of [1024, 768]) {
    await page.setViewportSize({ width, height: 800 })
    const next = await page.getByRole("button", { name: "Next", exact: true }).boundingBox()
    const view = await page
      .locator(".cal-views-wide:visible, .cal-views-narrow:visible")
      .boundingBox()
    const range = await page.locator(".cal-range").boundingBox()
    if (next === null || view === null || range === null) throw new Error("header missing")
    // Nothing overlaps, and the range keeps room to be read.
    const apart =
      next.y + next.height <= view.y ||
      next.y >= view.y + view.height ||
      next.x + next.width <= view.x
    expect(apart, `at ${width} px`).toBe(true)
    expect(range.width, `at ${width} px`).toBeGreaterThan(60)
  }

  // Forced colours keep the chips' and the switch's edges.
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ forcedColors: "active" })
  const outline = await page
    .locator("[data-calendar-board] .cal-chip")
    .first()
    .evaluate((chip) => getComputedStyle(chip).outlineStyle)
    .catch(() => "solid")
  expect(outline).toBe("solid")
  if ((await page.getByRole("button", { name: "Show calendars" }).count()) > 0) {
    await page.getByRole("button", { name: "Show calendars" }).click()
  }
  const track = page.locator("[data-switch-track]").first()
  await expect(track).toHaveCSS("outline-style", "solid")
  await expect(page.locator("[data-switch]").first()).not.toHaveCSS(
    "background-color",
    await track.evaluate(() => {
      const probe = document.createElement("div")
      probe.style.background = "SelectedItem"
      document.body.append(probe)
      const color = getComputedStyle(probe).backgroundColor
      probe.remove()
      return color
    }),
  )
})

test("a task's events: Schedule an event reads as the panel's other Add rows", async ({ page }) => {
  const project = await createProject(page.request, "Schedule row")
  const task = await createTask(page.request, project, unique("Plan the launch"))
  await page.goto(`/p/${project.slug}/t/${task.number}`)
  const schedule = page.getByRole("button", { name: "Schedule an event", exact: true })
  await expect(schedule).toBeVisible()
  await expect(schedule).toHaveCSS("font-size", "14px")
  await expect(schedule.locator("svg")).toHaveCount(1)
  const box = await schedule.boundingBox()
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(32)
})

test("Schedule an event opens over the task, filled in, and Save leaves you where you were", async ({
  page,
}) => {
  const project = await createProject(page.request, "Schedule over")
  const calendar = await calendarOf(page, project.id)
  const title = unique("Plan the launch")
  const task = await createTask(page.request, project, title)
  const newEvent = page.getByRole("dialog", { name: "New event" })
  const schedule = async (where: Locator, named: string) => {
    await where.getByRole("button", { name: "Schedule an event", exact: true }).click()
    await expect(newEvent).toBeVisible()
    await expect(newEvent.getByLabel("Title", { exact: true })).toHaveValue(title)
    await expect(newEvent.getByRole("button", { name: /^Calendar/ })).toContainText(calendar.name)
    await expect(newEvent.locator(".cal-scheduled-for")).toContainText(`#${task.number} ${title}`)
    await newEvent.getByLabel("Title", { exact: true }).fill(named)
    await newEvent.locator("button[type=submit][form=event-form]").click()
    await expect(newEvent).toHaveCount(0)
  }

  // From the task's page: the page stays, and its Events lists the new one.
  const onPage = `/p/${project.slug}/t/${task.number}`
  await page.goto(onPage)
  const first = unique("Launch sync")
  await schedule(page.getByRole("main"), first)
  await expect(page).toHaveURL(new RegExp(`${onPage}$`))
  await expect(page.getByRole("main").getByText(first)).toBeVisible()

  // Untouched, the form just closes; changed, the X asks first and Discard keeps nothing.
  await page
    .getByRole("main")
    .getByRole("button", { name: "Schedule an event", exact: true })
    .click()
  await expect(newEvent.getByLabel("Title", { exact: true })).toHaveValue(title)
  await page.keyboard.press("Escape")
  await expect(newEvent).toHaveCount(0)
  await expect(page.getByRole("alertdialog")).toHaveCount(0)
  await page
    .getByRole("main")
    .getByRole("button", { name: "Schedule an event", exact: true })
    .click()
  await expect(newEvent.getByLabel("Title", { exact: true })).toHaveValue(title)
  await newEvent.getByLabel("Title", { exact: true }).fill(unique("Thrown away"))
  await newEvent.getByRole("button", { name: "Close", exact: true }).click()
  const ask = page.getByRole("alertdialog", { name: "Discard changes?" })
  await expect(ask).toBeVisible()
  await ask.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(newEvent).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`${onPage}$`))

  // From the board's panel: the board and the panel stay.
  await page.goto(`/p/${project.slug}/board?task=${task.number}`)
  const panel = page.getByRole("dialog").filter({ hasText: title }).first()
  await expect(panel).toBeVisible()
  const second = unique("Launch review")
  await schedule(panel, second)
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/board\\?task=${task.number}$`))
  await expect(panel.getByText(second)).toBeVisible()
})

test("Schedule an event from a card's menu gives focus back to the card on Cancel and on Save", async ({
  page,
}) => {
  const project = await createProject(page.request, "Schedule card")
  const title = unique("Plan the review")
  await createTask(page.request, project, title)
  await page.goto(`/p/${project.slug}/board`)
  const card = page.locator("[data-task-id]").filter({ hasText: title })
  const actions = card.getByRole("button", { name: /^Actions for / })
  const newEvent = page.getByRole("dialog", { name: "New event" })
  const schedule = async (how: "click" | "context") => {
    if (how === "context") await card.click({ button: "right" })
    else await actions.click()
    await page.getByRole("menuitem", { name: "Schedule an event", exact: true }).click()
    await expect(newEvent.getByLabel("Title", { exact: true })).toHaveValue(title)
  }
  const focusOnCard = () =>
    expect
      .poll(() => card.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true)

  // From the "…", with the pointer, and from a right click on the card.
  await schedule("click")
  await newEvent.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(newEvent).toHaveCount(0)
  await focusOnCard()

  await schedule("context")
  await newEvent.getByLabel("Title", { exact: true }).fill(unique("Review sync"))
  await newEvent.locator("button[type=submit][form=event-form]").click()
  await expect(newEvent).toHaveCount(0)
  await focusOnCard()
  // Still there once the dialog and the overlay have left.
  await page.waitForTimeout(1_500)
  await focusOnCard()

  await schedule("context")
  await newEvent.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(newEvent).toHaveCount(0)
  await focusOnCard()
})

test("an event links a task and a doc from the app's picker, and each lists the event back", async ({
  page,
}) => {
  const project = await createProject(page.request, "Linked event")
  const calendar = await calendarOf(page, project.id)
  const taskTitle = unique("Budget review")
  const docTitle = unique("Apollo spec")
  const task = await createTask(page.request, project, taskTitle)
  const doc = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: docTitle,
  })
  await searchable(page.request, taskTitle)
  await searchable(page.request, docTitle)
  const day = farDay()
  const title = unique("Launch review")
  const event = await eventOn(page, calendar.id, {
    title,
    startsAt: `${day}T09:00:00.000Z`,
    endsAt: `${day}T10:00:00.000Z`,
  })
  const pick = async (words: string) => {
    const picker = page.getByRole("dialog", { name: "Link a task or doc" })
    await picker.getByRole("combobox").fill(words)
    await picker.getByRole("option", { name: new RegExp(words) }).click()
    await expect(picker).toBeHidden()
  }

  // From the details: linked at once, the picker's focus back on its button.
  await page.goto(`/x/calendar/event/${event.eventId}`)
  const main = page.getByRole("main")
  const link = main.getByRole("button", { name: "Link a task or doc", exact: true })
  await link.click()
  await pick(taskTitle)
  await expect(link).toBeFocused()
  await expect(main.getByRole("link", { name: taskTitle })).toHaveAttribute("href", `/t/${task.id}`)

  // From the form: linked when saved.
  await main.getByRole("button", { name: "Edit", exact: true }).click()
  const form = page.getByRole("dialog", { name: "Edit event" })
  await form.getByRole("button", { name: "Link a task or doc", exact: true }).click()
  await pick(docTitle)
  await expect(form.getByRole("link", { name: docTitle })).toBeVisible()
  await form.getByRole("button", { name: "Save", exact: true }).click()
  await expect(form).toBeHidden()
  await expect(main.getByRole("link", { name: docTitle })).toBeVisible()

  // Each item lists the event as other references are listed.
  await main.getByRole("link", { name: taskTitle }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/t/${task.number}`))
  // In "Linked from", beside the calendar's own Events panel that lists it too.
  await expect(
    page
      .getByRole("main")
      .getByRole("link", { name: title, exact: true })
      .and(page.locator(`[href="/x/calendar/event/${event.eventId}"]`)),
  ).toHaveCount(2)
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  await page.getByRole("tab", { name: "Backlinks", exact: true }).click()
  await expect(
    page.getByRole("region", { name: "Linked mentions" }).getByRole("link", { name: title }),
  ).toBeVisible()

  // Removed from the details, the link is gone from the event and from the task.
  await page.goto(`/x/calendar/event/${event.eventId}`)
  await main.getByRole("button", { name: `Remove ${taskTitle}`, exact: true }).click()
  await expect(main.getByRole("link", { name: taskTitle })).toBeHidden()
  await expect
    .poll(async () =>
      (
        await api<
          ReadonlyArray<{ readonly items: ReadonlyArray<{ readonly sourceTitle: string }> }>
        >(page.request, "GET", `/api/entities/${task.id}/backlinks`)
      ).flatMap((group) => group.items.map((item) => item.sourceTitle)),
    )
    .not.toContain(title)
})
