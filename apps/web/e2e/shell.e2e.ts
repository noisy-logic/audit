import { expect, test, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
  readonly name: string
}

/** The sidebar column; its width is the rail width when collapsed to icons. */
const sidebarWidth = async (page: Page) => {
  const box = await page.locator("[data-sidebar]").boundingBox()
  if (box === null) throw new Error("sidebar is not laid out")
  return box.width
}

const createProject = (page: Page, label: string) =>
  api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique(label),
  })

/** Pins `projectIds` before the app loads, so they lead the projects under Projects. */
const pinProjects = (page: Page, projectIds: ReadonlyArray<string>) =>
  page.addInitScript((ids) => {
    window.localStorage.setItem("audit.sidebar.pins", JSON.stringify(ids))
  }, projectIds)

/** The sidebar view's navigation landmark, as screen readers find it (inert views excluded). */
const view = (page: Page, name: string) => page.getByRole("navigation", { name, exact: true })

test("Ctrl+\\ collapses the sidebar to icons and the state survives a reload", async ({ page }) => {
  const project = await createProject(page, "Rail project")
  await page.goto(`/p/${project.slug}/board`)
  const board = view(page, "Project views").getByRole("link", { name: "Board", exact: true })
  await expect(board).toBeVisible()

  await page.keyboard.press("Control+Backslash")
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(64)
  // The label is still the accessible name through the tooltip.
  await expect(board).toBeVisible()
  // Every row and footer button fits inside the rail; rows are squares.
  const rail = await sidebarWidth(page)
  for (const name of ["Expand sidebar", "Keyboard shortcuts"]) {
    const box = await page.getByRole("button", { name, exact: true }).boundingBox()
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(rail)
  }
  const row = await board.boundingBox()
  expect(row?.width).toBeCloseTo(row?.height ?? 0, 1)

  await page.reload()
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(64)
  await expect(board).toBeVisible()

  await page.keyboard.press("Control+Backslash")
  await expect.poll(() => sidebarWidth(page)).toBeGreaterThan(200)
})

test("the sidebar width set with the keyboard survives a reload", async ({ page }) => {
  await page.goto("/projects")
  const handle = page.getByRole("separator", { name: "Resize sidebar" })
  await handle.focus()
  await page.keyboard.press("End")
  await expect(handle).toHaveAttribute("aria-valuenow", "480")
  await page.reload()
  await expect.poll(() => sidebarWidth(page)).toBeGreaterThanOrEqual(479)
  await page.getByRole("separator", { name: "Resize sidebar" }).focus()
  await page.keyboard.press("Home")
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(201)
  // 16 px a press.
  await page.keyboard.press("End")
  for (let step = 0; step < 10; step++) await page.keyboard.press("ArrowLeft")
  await expect(page.getByRole("separator", { name: "Resize sidebar" })).toHaveAttribute(
    "aria-valuenow",
    "320",
  )
})

test("the breadcrumb on a project board names the project and Board", async ({ page }) => {
  const project = await createProject(page, "Shell project")
  await page.goto(`/p/${project.slug}/board`)

  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs).toContainText(project.name)
  await expect(crumbs).toContainText("Board")
})

test("opening a project slides to its view; Back returns to the workspace page", async ({
  page,
}) => {
  const project = await createProject(page, "Enter project")
  await pinProjects(page, [project.id])
  await page.goto("/projects")

  // Pinned projects lead the projects listed under Projects.
  await view(page, "Workspace").getByRole("link", { name: project.name }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/board$`))
  const projectViews = view(page, "Project views")
  await expect(projectViews.getByRole("link", { name: "Board", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await expect(view(page, "Workspace")).toHaveCount(0)

  await page.getByRole("link", { name: "Back to Projects" }).click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(
    view(page, "Workspace").getByRole("link", { name: "Projects", exact: true }),
  ).toHaveAttribute("aria-current", "page")
  await expect(view(page, "Project views")).toHaveCount(0)

  // Browser Back returns to the project, and its view with it.
  await page.goBack()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/board$`))
  await expect(view(page, "Project views")).toBeVisible()
})

test("a reload keeps the view of every section", async ({ page }) => {
  const project = await createProject(page, "Reload project")
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    [`/p/${project.slug}/board`, "Project views", "Board"],
    ["/projects", "Workspace", "Projects"],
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
  await page.goto(`/p/${first.slug}/board`)

  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await crumbs.getByRole("button", { name: "Switch project" }).click()
  // The switcher lists the projects as links, filtered by what is typed.
  await page.getByRole("link", { name: second.name, exact: true }).click()

  await expect(page).toHaveURL(new RegExp(`/p/${second.slug}/board$`))
  await expect(crumbs).toContainText(second.name)
  await expect(view(page, "Project views").getByRole("link", { name: "Board" })).toHaveAttribute(
    "aria-current",
    "page",
  )
})

test("every page change moves focus to the new page's heading and announces it by name", async ({
  page,
}) => {
  const first = await createProject(page, "Focus from")
  const second = await createProject(page, "Focus to")
  const announcer = page.locator("[data-announcer]")
  const heading = (name: string) => page.getByRole("heading", { level: 1, name, exact: true })
  await page.goto("/projects")

  await page.getByRole("link", { name: first.name, exact: true }).first().focus()
  await page.keyboard.press("Enter")
  await expect(heading(`${first.name} board`)).toBeFocused()
  await expect(announcer).toHaveText(`${first.name} board`)

  // The same page for another project is another page.
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await crumbs.getByRole("button", { name: "Switch project" }).click()
  await page.getByRole("link", { name: second.name, exact: true }).click()
  await expect(heading(`${second.name} board`)).toBeFocused()
  await expect(announcer).toHaveText(`${second.name} board`)

  await crumbs.getByRole("link", { name: "Projects" }).focus()
  await page.keyboard.press("Enter")
  await expect(heading("Projects")).toBeFocused()
  await expect(announcer).toHaveText("Projects")
})

test("/ opens search and g then p goes to Projects, but not while typing", async ({ page }) => {
  const project = await createProject(page, "Keys project")
  await page.goto(`/p/${project.slug}/board`)
  await expect(view(page, "Project views")).toBeVisible()

  await page.locator("body").press("/")
  const search = page.getByRole("combobox", { name: "Search or run a command" })
  await expect(search).toBeFocused()
  await page.keyboard.type("g p")
  await expect(search).toHaveValue("g p")
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/board$`))
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()

  await page.locator("body").press("g")
  await page.keyboard.press("p")
  await expect(page).toHaveURL(/\/projects$/)
})

test("with single-key shortcuts off, /, g i, n and x do nothing; on, they work; the choice survives a reload", async ({
  page,
}) => {
  const project = await createProject(page, "Single keys")
  const boards = await api<ReadonlyArray<{ readonly id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const task = await api<{ readonly id: string }>(
    page.request,
    "POST",
    `/api/boards/${boards[0]!.id}/tasks`,
    { title: unique("Single key card") },
  )
  const toggle = page.getByRole("switch", { name: "Single-key shortcuts" })
  const setSwitch = async (on: boolean) => {
    await page.goto("/settings/profile")
    await expect(toggle).toBeChecked({ checked: !on })
    await toggle.press("Space")
    await expect(toggle).toBeChecked({ checked: on })
    await page.reload()
    await expect(toggle).toBeChecked({ checked: on })
  }
  const boardUrl = new RegExp(`/p/${project.slug}/board$`)
  const card = page.locator(`[data-task-id="${task.id}"] [data-card-title]`)
  const search = page.getByRole("combobox", { name: "Search or run a command" })
  const newTask = page.getByRole("dialog", { name: "New task", exact: true })
  const selected = page.getByRole("toolbar", { name: "Selected tasks" })
  const openBoard = async () => {
    await page.goto(`/p/${project.slug}/board`)
    await expect(card).toBeVisible()
  }

  await setSwitch(false)
  await openBoard()
  await page.locator("body").press("/")
  await page.keyboard.press("g")
  await page.keyboard.press("i")
  await card.focus()
  await page.keyboard.press("n")
  await page.keyboard.press("x")
  // Nothing comes, even after a moment.
  await page.waitForTimeout(300)
  await expect(search).toBeHidden()
  await expect(newTask).toHaveCount(0)
  await expect(selected).toBeHidden()
  await expect(page).toHaveURL(boardUrl)

  await setSwitch(true)
  await openBoard()
  await card.focus()
  await page.keyboard.press("x")
  await expect(selected).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(selected).toBeHidden()
  await page.keyboard.press("n")
  await expect(newTask).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(newTask).toHaveCount(0)
  await page.locator("body").press("/")
  await expect(search).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()
  await page.locator("body").press("g")
  await page.keyboard.press("i")
  await expect(page).toHaveURL(/\/inbox$/)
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

  // Slow answers: each search response arrives 800 ms late.
  await page.route("**/api/search?*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800))
    await route.continue()
  })
  await page.goto("/projects")
  await expect(view(page, "Workspace")).toBeVisible()
  await page.locator("body").press("Control+k")
  const search = page.getByRole("combobox", { name: "Search or run a command" })
  await expect(search).toBeFocused()
  // Typed at a normal pace and Enter pressed at once, before the results are back.
  await search.pressSequentially(title, { delay: 40 })
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/t/\\d+$`))
  // The title is the task page's editable heading.
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title)
})

test("a doc's exact title in the palette puts it first, above tasks whose titles start alike", async ({
  page,
}) => {
  const project = await createProject(page, "Exact project")
  const boards = await api<ReadonlyArray<{ readonly id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const title = unique("Exact plan")
  for (const day of ["Monday", "Tuesday"]) {
    await api(page.request, "POST", `/api/boards/${boards[0]!.id}/tasks`, {
      title: `${title} ${day}`,
    })
  }
  const doc = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title,
  })
  await expect
    .poll(async () => {
      const found = await api<{ readonly hits: ReadonlyArray<{ readonly title: string }> }>(
        page.request,
        "GET",
        `/api/search?q=${encodeURIComponent(title)}`,
      )
      return found.hits.length
    })
    .toBeGreaterThanOrEqual(3)

  await page.goto(`/p/${project.slug}/board`)
  await page.locator("body").press("Control+k")
  const search = page.getByRole("combobox", { name: "Search or run a command" })
  await search.pressSequentially(title.toLowerCase(), { delay: 20 })
  const best = page.getByRole("group", { name: "Best match" })
  await expect(best.getByRole("option")).toHaveCount(1)
  await expect(best.getByRole("option")).toContainText(title)
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/${doc.id}`))
})

test.describe("mobile shell", () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test("the bottom tab bar's More drawer opens a project", async ({ page }) => {
    const project = await createProject(page, "Drawer project")
    await pinProjects(page, [project.id])
    await page.goto("/projects")
    const primary = page.getByRole("navigation", { name: "Tabs", exact: true })
    await expect(primary).toBeVisible()

    await primary.getByRole("button", { name: "More", exact: true }).click()
    const drawer = page.getByRole("dialog")
    await expect(drawer).toBeVisible()
    await drawer.getByRole("link", { name: project.name }).click()

    await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/board$`))
    await expect(drawer).toBeHidden()
  })

  test("in a project the drawer opens on the project's views", async ({ page }) => {
    const project = await createProject(page, "Phone project")
    await page.goto(`/p/${project.slug}/board`)
    // Phones show Back and the object's name instead of the full breadcrumb.
    await expect(page.getByRole("link", { name: "Back to Projects" })).toBeVisible()

    await page
      .getByRole("navigation", { name: "Tabs", exact: true })
      .getByRole("button", { name: "More", exact: true })
      .click()
    const drawer = page.getByRole("dialog")
    const projectViews = drawer.getByRole("navigation", { name: "Project views" })
    await expect(projectViews.getByRole("link", { name: "Board", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
    // Back is a link to the workspace page the project was opened from; the drawer closes on it.
    await drawer.getByRole("link", { name: "Back to Projects" }).click()
    await expect(page).toHaveURL(/\/projects$/)
    await expect(drawer).toBeHidden()
  })
})

test("the projects page, a board and the sidebar hold still while they load, first and again", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000)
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
    for (const path of ["/projects", `/p/${project.slug}/board`]) {
      expect
        .soft(await shifted(() => target.goto(path)), `first load of ${path}`)
        .toBeLessThan(0.01)
      expect.soft(await shifted(() => target.reload()), `reload of ${path}`).toBeLessThan(0.01)
    }
  } finally {
    await context.close()
  }
})

test("a toolbar gives up its search's width before it wraps, and Filter holds still", async ({
  page,
}) => {
  const project = await createProject(page, "Toolbar")
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/p/${project.slug}/board`)
  const search = page.getByRole("searchbox", { name: "Search this board" })
  await search.fill("retry")
  // The views' button says so once the search is in the address; nothing moves after.
  await expect(page.getByRole("button", { name: /^Views: / })).toHaveText("Unsaved filters")
  const filter = page.getByRole("button", { name: "Filter", exact: true })
  const filterAt = await filter.boundingBox()
  await filter.click()
  await page.getByRole("menuitem", { name: "Priority" }).click()
  await page.getByRole("menuitemradio", { name: "Urgent" }).click()
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Remove Priority/ })).toBeVisible()
  expect((await filter.boundingBox())?.x).toBe(filterAt?.x)
  // The saved views' button is the toolbar's last item.
  const end = page.getByRole("button", { name: /^Views: / })

  // Narrower and narrower: the row may wrap only once the search is down to its 160 px. Right
  // after a wrap the search grows into the room the moved items left, so it is read one step
  // (8 px) before.
  let searchWidth: number | undefined
  let wrapped = false
  for (let width = 1440; width >= 800 && !wrapped; width -= 8) {
    await page.setViewportSize({ width, height: 900 })
    const field = await search.boundingBox()
    const last = await end.boundingBox()
    if (field === null || last === null) throw new Error("the toolbar is not laid out")
    wrapped = last.y > field.y + field.height
    if (!wrapped) searchWidth = field.width
  }
  expect(wrapped).toBe(true)
  expect(searchWidth).toBeLessThanOrEqual(170)
})
