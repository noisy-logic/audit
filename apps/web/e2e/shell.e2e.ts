import { expect, test, type Page } from "@playwright/test"
import {
  BASE_URL,
  CALENDAR_API,
  OWNER_STATE,
  api,
  enableCalendar,
  randomProjectKey,
  unique,
} from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly key: string
  readonly name: string
}

// The calendar's places in the shell are there only while it is on; a fresh workspace has it off.
test.beforeEach(({ page }) => enableCalendar(page.request))

/** The sidebar column; its width is the rail width when collapsed to icons. */
const sidebarWidth = async (page: Page) => {
  const box = await page.getByRole("navigation", { name: "Primary", exact: true }).boundingBox()
  if (box === null) throw new Error("sidebar is not laid out")
  return box.width
}

const createProject = (page: Page, label: string) =>
  api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key: randomProjectKey(),
    name: unique(label),
  })

/** Pins `projectIds` before the app loads, so they lead the sidebar's Projects group. */
const pinProjects = (page: Page, projectIds: ReadonlyArray<string>) =>
  page.addInitScript((ids) => {
    window.localStorage.setItem("audit.sidebar.pins", JSON.stringify(ids))
  }, projectIds)

/** The sidebar view's navigation landmark, as screen readers find it (inert views excluded). */
const view = (page: Page, name: string) => page.getByRole("navigation", { name, exact: true })

test("Ctrl+\\ collapses the sidebar to icons and the state survives a reload", async ({ page }) => {
  await page.goto("/")
  const docs = page.getByRole("link", { name: "Docs", exact: true }).first()
  await expect(docs).toBeVisible()

  await page.keyboard.press("Control+Backslash")
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(64)
  // The label is still the accessible name through the tooltip.
  await expect(docs).toBeVisible()

  await page.reload()
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(64)
  await expect(page.getByRole("link", { name: "Docs", exact: true }).first()).toBeVisible()

  await page.keyboard.press("Control+Backslash")
  await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(200)
})

test("the sidebar width set with the keyboard survives a reload", async ({ page }) => {
  await page.goto("/")
  const handle = page.getByRole("separator", { name: "Resize sidebar" })
  await handle.focus()
  await page.keyboard.press("End")
  await expect(handle).toHaveAttribute("aria-valuenow", "360")
  await page.reload()
  await expect.poll(() => sidebarWidth(page)).toBeGreaterThanOrEqual(359)
  await page.getByRole("separator", { name: "Resize sidebar" }).focus()
  await page.keyboard.press("Home")
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(221)
  await page.keyboard.press("End")
  for (let step = 0; step < 10; step++) await page.keyboard.press("ArrowLeft")
  await expect(page.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute(
    "aria-valuenow",
    "260",
  )
})

test("the breadcrumb on a project board names the project and Board", async ({ page }) => {
  const project = await createProject(page, "Shell project")
  await page.goto(`/p/${project.key}/board`)

  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs).toContainText(project.key)
  await expect(crumbs).toContainText("Board")
})

test("opening a project slides to its view; Back returns to the workspace page", async ({
  page,
}) => {
  const project = await createProject(page, "Enter project")
  await pinProjects(page, [project.id])
  await page.goto("/docs")

  await view(page, "Workspace").getByRole("link", { name: project.name }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/board$`))
  const projectViews = view(page, "Project views")
  await expect(projectViews.getByRole("link", { name: "Board", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(view(page, "Workspace")).toHaveCount(0)
  // The tab row is gone: the views live in the sidebar.
  await projectViews.getByRole("link", { name: "List", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/list$`))

  await page.getByRole("link", { name: "Back to workspace" }).click()
  await expect(page).toHaveURL(/\/docs$/)
  await expect(
    view(page, "Workspace").getByRole("link", { name: "Docs", exact: true }),
  ).toHaveAttribute("aria-current", "page")
  await expect(view(page, "Project views")).toHaveCount(0)

  // Browser Back returns to the project, and its view with it.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/list$`))
  await expect(view(page, "Project views")).toBeVisible()
})

test("a reload keeps the view of every section", async ({ page }) => {
  const project = await createProject(page, "Reload project")
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    [`/p/${project.key}/list`, "Project views", "List"],
    ["/admin/members", "Admin console", "Members"],
    ["/settings/notifications", "Settings", "Notifications"],
    ["/x/calendar/", "Workspace", "Calendar"],
  ]
  for (const [path, name, current] of cases) {
    await page.goto(path)
    await page.reload()
    await expect(
      view(page, name).getByRole("link", { name: current, exact: true }),
    ).toHaveAttribute("aria-current", "page")
  }
})

test("the breadcrumb switcher moves to another project on the same page", async ({ page }) => {
  const first = await createProject(page, "Switch from")
  const second = await createProject(page, "Switch to")
  await page.goto(`/p/${first.key}/list`)

  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await crumbs.getByRole("button", { name: "Switch project" }).click()
  await page.getByRole("menuitem", { name: new RegExp(second.key) }).click()

  await expect(page).toHaveURL(new RegExp(`/p/${second.key}/list$`))
  await expect(crumbs).toContainText(second.key)
  await expect(view(page, "Project views").getByRole("link", { name: "List" })).toHaveAttribute(
    "aria-current",
    "page",
  )
})

test("/ opens search and g then d goes to Docs, but not while typing", async ({ page }) => {
  await page.goto("/inbox")
  await expect(view(page, "Workspace")).toBeVisible()

  await page.locator("body").press("/")
  const search = page.getByPlaceholder("Search or run a command…")
  await expect(search).toBeFocused()
  await page.keyboard.type("g d")
  await expect(search).toHaveValue("g d")
  await expect(page).toHaveURL(/\/inbox$/)
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()

  await page.locator("body").press("g")
  await page.keyboard.press("d")
  await expect(page).toHaveURL(/\/docs$/)
  await page.keyboard.press("g")
  await page.keyboard.press("h")
  await expect(page).toHaveURL(/\/$/)
})

test("Enter in the palette opens the first result, even when results come slowly", async ({
  page,
}) => {
  const project = await createProject(page, "Palette project")
  const boards = await api<ReadonlyArray<{ readonly id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const title = unique("Palette target")
  await api(page.request, "POST", `/api/boards/${boards[0]!.id}/tasks`, { title })
  // The search index catches up asynchronously; wait until quick find knows the task.
  await expect
    .poll(async () => {
      const hits = await api<ReadonlyArray<{ readonly title: string }>>(
        page.request,
        "GET",
        `/api/search/quick?q=${encodeURIComponent(title)}`,
      )
      return hits.some((hit) => hit.title === title)
    })
    .toBe(true)

  // Slow answers: each quick-find response arrives 800 ms late.
  await page.route("**/api/search/quick*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    await route.continue()
  })
  await page.goto("/inbox")
  await expect(view(page, "Workspace")).toBeVisible()
  await page.locator("body").press("Control+k")
  const search = page.getByRole("combobox", { name: "Search or run a command" })
  await expect(search).toBeFocused()
  // Typed at a normal pace and Enter pressed at once, before the results are back.
  await search.pressSequentially(title, { delay: 40 })
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/p/${project.key}/t/\\d+$`))
  await expect(page.getByText(title).first()).toBeVisible()
})

test.describe("mobile shell", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("the bottom tab bar's More drawer navigates to Calendar", async ({ page }) => {
    await page.goto("/")
    const primary = page.getByRole("navigation", { name: "Primary", exact: true })
    await expect(primary).toBeVisible()

    await primary.getByRole("button", { name: "More", exact: true }).click()
    const drawer = page.getByRole("dialog")
    await expect(drawer).toBeVisible()
    await drawer.getByText("Calendar", { exact: true }).click()

    await expect(page).toHaveURL(/\/x\/calendar\/$/)
  })

  test("in a project the drawer opens on the project's views", async ({ page }) => {
    const project = await createProject(page, "Phone project")
    await page.goto(`/p/${project.key}/board`)
    // Phones show Back and the object's name instead of the full breadcrumb.
    await expect(page.getByRole("link", { name: "Back to Projects" })).toBeVisible()

    await page
      .getByRole("navigation", { name: "Primary", exact: true })
      .getByRole("button", { name: "More", exact: true })
      .click()
    const drawer = page.getByRole("dialog")
    const projectViews = drawer.getByRole("navigation", { name: "Project views" })
    await expect(projectViews.getByRole("link", { name: "Board", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await projectViews.getByRole("link", { name: "Calendar", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/x/calendar/\\?project=${project.key}$`))
    await expect(drawer).toBeHidden()
  })
})

test("home, the calendar and the sidebar hold still while they load, first and again", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
  // Something in every section of Home, the sidebar's Recents and the calendar's task row.
  const me = await api<{ userId: string }>(page.request, "GET", "/api/me")
  const project = await createProject(page, "Steady")
  const boards = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const board = boards[0]
  if (board === undefined) throw new Error("the project has no board")
  for (const days of [-1, 0, 2]) {
    await api(page.request, "POST", `/api/boards/${board.id}/tasks`, {
      title: unique("Steady task"),
      dueAt: new Date(Date.now() + days * 86_400_000).toISOString(),
      assignees: [me.userId],
    })
  }
  const calendars = await api<ReadonlyArray<{ id: string; projectId: string | null }>>(
    page.request,
    "GET",
    `${CALENDAR_API}/calendars`,
  )
  const calendar = calendars.find((candidate) => candidate.projectId === project.id)
  if (calendar === undefined) throw new Error("the project has no calendar")
  const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
  await api(page.request, "POST", `${CALENDAR_API}/calendars/${calendar.id}/events`, {
    title: unique("Steady event"),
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
  for (let index = 0; index < 3; index++) {
    const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
      parentId: project.id,
      title: unique("Steady doc"),
    })
    const recorded = await page.request.post("/api/search/recent", {
      data: { entityId: doc.id },
      headers: { origin: BASE_URL },
    })
    expect(recorded.ok()).toBe(true)
  }

  const context = await browser.newContext({
    storageState: OWNER_STATE,
    viewport: { width: 1440, height: 900 },
    // The worker's precache would race the page for the network.
    serviceWorkers: "block",
  })
  const target = await context.newPage()
  /** The page's cumulative layout shift once `load` has settled: shifts not caused by input. */
  const shifted = async (load: () => Promise<unknown>) => {
    await load()
    await target.waitForLoadState("networkidle")
    return target.evaluate(() => {
      const total = Promise.withResolvers<number>()
      new PerformanceObserver((list) => {
        // The Layout Instability API's entries; lib.dom has no type for them.
        const shifts = list.getEntries() as Array<
          PerformanceEntry & { readonly value: number; readonly hadRecentInput: boolean }
        >
        total.resolve(
          shifts
            .filter((shift) => !shift.hadRecentInput)
            .reduce((sum, shift) => sum + shift.value, 0),
        )
      }).observe({ type: "layout-shift", buffered: true })
      // No entry at all: nothing moved.
      setTimeout(() => total.resolve(0), 500)
      return total.promise
    })
  }
  try {
    for (const path of ["/", "/x/calendar/", "/inbox"]) {
      expect
        .soft(await shifted(() => target.goto(path)), `first load of ${path}`)
        .toBeLessThan(0.01)
      expect.soft(await shifted(() => target.reload()), `reload of ${path}`).toBeLessThan(0.01)
    }
  } finally {
    await context.close()
  }
})
