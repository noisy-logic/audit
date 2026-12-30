/**
 * Installed components in the interface, end to end: the probe test component is installed through
 * the API (the admin page has its own spec, `components-store.e2e.ts`), then each place it fills
 * is used: its page and note page, the sidebar entry with its badge, its settings panels and its
 * palette command, its failure panel, and turned off while its page is open.
 *
 * `E2E_SHOTS_DIR` saves screenshots there of the probe's page, its failure and its page turned off,
 * light and dark, at 1440, 1024 and 375 px.
 */
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { sidebarEntry, turnOff, turnOnBundled } from "./components-shared.ts"
import { api, BASE_URL, enableCalendar, enableMail, unique } from "./helpers.ts"

const SHOTS = process.env.E2E_SHOTS_DIR ?? ""

/** Saves `name` light and dark at desktop, tablet and phone width, then restores the page as it was. */
const shoot = async (page: Page, name: string) => {
  if (SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  const size = page.viewportSize() ?? { width: 1440, height: 900 }
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [375, 812],
  ] as const) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(SHOTS, `${name}-${scheme}-${width}.png`), fullPage: true })
    }
  }
  await page.setViewportSize(size)
  await page.emulateMedia({ colorScheme: "light" })
}

const post = (page: Page, path: string, data?: unknown) =>
  page.request.fetch(path, { method: "POST", data: data ?? {}, headers: { origin: BASE_URL } })

test.describe.configure({ mode: "serial" })

test.beforeEach(async ({ page }) => {
  await turnOnBundled(page.request, "probe")
})

test("the probe's page, note page, badge, settings and palette work", async ({ page }) => {
  await page.goto("/")
  await sidebarEntry(page).click()
  await expect(page).toHaveURL(/\/x\/probe$/)
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  // The host's locale and time zone reach the component.
  await expect(page.getByText(/Locale en/)).toBeVisible()
  // Its own `x:` classes are styled by its scoped stylesheet.
  await expect(page.getByTestId("probe-styled")).toHaveCSS("display", "flex")

  const text = unique("probe note")
  await page.getByLabel("New note").fill(text)
  await page.getByRole("button", { name: "Add note" }).click()
  await expect(page.getByRole("link", { name: text })).toBeVisible()
  await shoot(page, "probe-page")

  // A realtime push from its server refreshes its badge.
  const me = await api<{ id: string }>(page.request, "GET", "/api/components/probe/me")
  await post(page, `/api/components/probe/realtime/${me.id}`)
  await expect(sidebarEntry(page)).toContainText(/[1-9]/)

  // Its note page: params and query, title and breadcrumb.
  await page.getByRole("link", { name: text }).click()
  await expect(page).toHaveURL(/\/x\/probe\/notes\/\d+\?from=list$/)
  await expect(page.getByRole("heading", { name: /^Note \d+$/, level: 1 })).toBeVisible()
  await expect(page.getByText("From list")).toBeVisible()
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" })
  await expect(crumbs.getByRole("link", { name: "Probe" })).toBeVisible()
  await expect(page).toHaveTitle(/^Note \d+ · /)

  await page.goto("/settings/x/probe")
  await expect(page.getByText("Probe settings of Olivia Owner.")).toBeVisible()
  await page.goto("/admin/x/probe")
  await expect(page.getByText("Probe workspace settings work.")).toBeVisible()

  // Its page is a place of the palette.
  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Search or run a command" })
  await palette.getByRole("combobox").fill("Probe")
  await palette.getByRole("option", { name: "Probe" }).first().click()
  await expect(page).toHaveURL(/\/x\/probe$/)
})

test("its project view is listed with the project's views, in the frame a board has", async ({
  page,
}) => {
  const [first, second] = await Promise.all(
    ["Probe view one", "Probe view two"].map((name) =>
      api<{ id: string; slug: string; name: string }>(page.request, "POST", "/api/projects", {
        name: unique(name),
      }),
    ),
  )
  await page.goto(`/p/${first!.slug}/board`)
  const views = page.getByRole("navigation", { name: "Project views" })
  const listed = views.getByRole("link", { name: "Probe view", exact: true })
  await expect(listed).toHaveAttribute("href", `/p/${first!.slug}/x/probe/notes`)
  // Among the project's own views, before Settings.
  const names = await views.getByRole("link").allTextContents()
  expect(names.indexOf("Probe view")).toBeGreaterThan(names.indexOf("List"))
  expect(names.indexOf("Probe view")).toBeLessThan(names.indexOf("Settings"))
  await expect(listed.locator("svg")).toHaveCount(1)
  await expect(listed).not.toHaveAttribute("aria-current", "page")

  await listed.click()
  await expect(page).toHaveURL(new RegExp(`/p/${first!.slug}/x/probe/notes$`))
  await expect(listed).toHaveAttribute("aria-current", "page")
  await expect(page.getByText(`Probe view of ${first!.slug}, count 0`)).toBeVisible()
  await expect(page).toHaveTitle(new RegExp(`^Probe view · ${first!.name}`))
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs.getByRole("link", { name: "Projects" })).toBeVisible()
  await expect(crumbs.getByRole("link", { name: first!.name })).toHaveAttribute(
    "href",
    `/p/${first!.slug}/board`,
  )
  await expect(crumbs).toContainText("Probe view")
  await page.getByRole("button", { name: "Count up" }).click()
  await expect(page).toHaveURL(/\?count=1$/)

  // Switching project keeps the same view.
  await crumbs.getByRole("button", { name: "Switch project" }).click()
  await page.getByRole("link", { name: second!.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${second!.slug}/x/probe/notes$`))
  await expect(page.getByText(`Probe view of ${second!.slug}, count 0`)).toBeVisible()
  await expect(views.getByRole("link", { name: "Probe view", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )

  // On a phone, the project's navigation behind More lists it too.
  await page.setViewportSize({ width: 375, height: 812 })
  await page
    .getByRole("navigation", { name: "Tabs", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .click()
  const drawer = page.getByRole("dialog")
  const phoneViews = drawer.getByRole("navigation", { name: "Project views" })
  await expect(phoneViews.getByRole("link", { name: "Probe view", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await phoneViews.getByRole("link", { name: "Board", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${second!.slug}/board$`))
})

test("a component that throws shows a readable failure with a retry", async ({ page }) => {
  await page.goto("/x/probe?explode=1")
  const failure = page.getByRole("alert").filter({ hasText: "Probe could not load" })
  await expect(failure.getByText("The probe exploded on purpose")).toBeVisible()
  await expect(failure.getByRole("button", { name: "Try again" })).toBeVisible()
  await shoot(page, "probe-failure")
  // The rest of the app is still there.
  await expect(sidebarEntry(page)).toBeVisible()
})

/** A project with `count` tasks, made through the API; the last ones are assigned to `assignee`. */
const projectWithTasks = async (page: Page, name: string, count: number, assignee?: string) => {
  const project = await api<{ id: string; slug: string; defaultBoardId: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique(name) },
  )
  for (let start = 0; start < count; start += 25) {
    await Promise.all(
      Array.from({ length: Math.min(25, count - start) }, (_, index) =>
        api(page.request, "POST", `/api/boards/${project.defaultBoardId}/tasks`, {
          title: `${name} ${start + index}`,
          ...(assignee === undefined ? {} : { assignees: [assignee] }),
        }),
      ),
    )
  }
  return project
}

const marksAsked = (page: Page) =>
  api<{ calls: number; tasks: number; largest: number }>(
    page.request,
    "GET",
    "/api/components/probe/marks/asked",
  )

test("its marks show on cards in the board, My tasks and the task list, read out, and change live", async ({
  page,
}) => {
  const me = await api<{ id: string }>(page.request, "GET", "/api/components/probe/me")
  const project = await projectWithTasks(page, "Marked", 3, me.id)
  const marks = page.locator('[data-task-mark="probe:status"]')

  await page.goto(`/p/${project.slug}/board`)
  const card = page.getByRole("listitem").filter({ hasText: "Marked 0" })
  const first = card.locator('[data-task-mark="probe:status"]')
  await expect(first).toHaveAttribute("title", /^Probe mark \d+$/)
  const before = Number(((await first.getAttribute("title")) ?? "").split(" ").at(-1))
  // Read out with the card, not only drawn.
  await expect(card).toContainText(`Probe mark ${before}`)
  await expect(marks).toHaveCount(3)

  // A realtime push from its server changes the marks in place.
  await post(page, "/api/components/probe/marks/next")
  await expect(first).toHaveAttribute("title", `Probe mark ${before + 1}`)
  await expect(card).toContainText(`Probe mark ${before + 1}`)

  await page.goto(`/p/${project.slug}/list`)
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "Marked 1" })
      .locator('[data-task-mark="probe:status"]'),
  ).toHaveAttribute("title", `Probe mark ${before + 1}`)

  await page.goto("/my-tasks")
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "Marked 2" })
      .locator('[data-task-mark="probe:status"]'),
  ).toHaveAttribute("title", `Probe mark ${before + 1}`)

  // Turned off, its marks go with it.
  await page.goto(`/p/${project.slug}/board`)
  await expect(marks).toHaveCount(3)
  await turnOff(page.request, "probe")
  await expect(marks).toHaveCount(0)
})

test("marks on a board of 2,000 cards are asked only for the cards in view and cost no visible time at 4x CPU", async ({
  page,
}) => {
  test.setTimeout(400_000)
  const project = await projectWithTasks(page, "Weighed", 2000)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })

  interface Run {
    readonly p95: number
    readonly long: number
    readonly busyMs: number
  }
  /**
   * While the column scrolls through its cards at a quarter of the CPU's speed: the frames' times
   * and how long the page's main thread was busy.
   */
  const scrollFrames = async (): Promise<Run> => {
    await page.goto(`/p/${project.slug}/board`)
    await expect(backlog.locator("[data-card-title]").first()).toBeVisible()
    await page.waitForTimeout(500)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Performance.enable")
    const busy = async () =>
      (await cdp.send("Performance.getMetrics")).metrics.find(
        (metric) => metric.name === "TaskDuration",
      )?.value ?? 0
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
    const busyBefore = await busy()
    await page.evaluate(() => {
      const frames: Array<number> = []
      ;(window as unknown as { frames_: Array<number> }).frames_ = frames
      let last = performance.now()
      const tick = (now: number) => {
        frames.push(now - last)
        last = now
        if (frames.length < 5000) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await backlog.locator("[data-card-title]").first().hover()
    for (let turn = 0; turn < 30; turn++) {
      await page.mouse.wheel(0, 600)
      await page.waitForTimeout(60)
    }
    await page.waitForTimeout(800)
    const frames = await page.evaluate(() =>
      (window as unknown as { frames_: Array<number> }).frames_.slice(1),
    )
    const busyMs = Math.round(((await busy()) - busyBefore) * 1000)
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 })
    await cdp.detach()
    const sorted = frames.toSorted((a, b) => a - b)
    return {
      p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      long: frames.filter((frame) => frame > 50).length,
      busyMs,
    }
  }

  // The same component either way, its marks on or off. The runs take turns, so neither gains
  // more from a warm cache, and the middle one of three stands for each side: other work on the
  // machine doubles a single run, and its best and worst with it.
  const mode = (on: boolean) => post(page, "/api/components/probe/marks/mode", { on })
  const runs: Record<"marked" | "plain", Array<Run>> = { marked: [], plain: [] }
  const asked = await marksAsked(page)
  let after = asked
  for (const on of [true, false, true, false, true, false]) {
    await mode(on)
    runs[on ? "marked" : "plain"].push(await scrollFrames())
    if (!on) continue
    await expect(backlog.locator('[data-task-mark="probe:status"]').first()).toBeVisible()
    if (after === asked) after = await marksAsked(page)
  }
  await mode(true)
  const middle = (list: ReadonlyArray<Run>) =>
    list.map((run) => run.busyMs).toSorted((a, b) => a - b)[1] ?? Number.POSITIVE_INFINITY
  console.log(
    `[marks] 2,000 cards at 4x CPU: with marks ${JSON.stringify(runs.marked)}, without ${JSON.stringify(runs.plain)}; one scroll asked ${after.tasks - asked.tasks} tasks in ${after.calls - asked.calls} calls`,
  )

  // Only the cards near the view were asked for, at most 100 at a time.
  expect(after.largest).toBeLessThanOrEqual(100)
  expect(after.tasks - asked.tasks).toBeLessThan(600)
  // No visible cost: the marks take about a fifth more of the main thread's time while cards fly
  // by, at any load of the machine (1.07 to 1.32 in thirty runs).
  expect(middle(runs.marked) / middle(runs.plain)).toBeLessThan(1.5)
})

test("its panel opens by shortcut beside the page, follows what is open and takes its actions; all of it goes while it is not available", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string; name: string; defaultBoardId: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique("Probe panel project") },
  )
  const title = unique("Probe panel task")
  const task = await api<{ id: string }>(
    page.request,
    "POST",
    `/api/boards/${project.defaultBoardId}/tasks`,
    { title },
  )
  await page.goto(`/p/${project.slug}/board`)
  const toggle = page.getByRole("button", { name: "Probe panel", exact: true })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  // Nothing of the panel is drawn before it opens.
  await expect(page.getByTestId("probe-panel")).toHaveCount(0)

  await page.keyboard.press("ControlOrMeta+Shift+Y")
  const panel = page.getByRole("complementary", { name: "Probe panel", exact: true })
  await expect(
    panel.getByText(
      `Probe panel side on /p/${project.slug}/board, project ${project.name}, no item`,
    ),
  ).toBeVisible()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  // The page narrows for it: nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()?.width ?? 1280,
  )

  // An action on an item's menu opens it with what it asked.
  await page.getByRole("button", { name: "Actions for #1", exact: true }).click()
  await page.getByRole("menuitem", { name: "Probe look", exact: true }).click()
  await expect(panel.getByText(`Asked: {"looked":"${title}"}`)).toBeVisible()

  // It stays open from page to page (a reload too) and names the task the page shows; it writes
  // into the field last written in, undoably.
  await page.goto(`/t/${task.id}`)
  await expect(panel.getByText(new RegExp(`, task ${title}$`))).toBeVisible()
  await page.getByRole("button", { name: "Write a comment…", exact: true }).click()
  const comment = page.getByRole("textbox", { name: "New comment" })
  await comment.click()
  await panel.getByRole("button", { name: "Write into the field" }).click()
  await expect(comment).toContainText("from the probe panel")
  await shoot(page, "probe-panel")

  // Escape closes it and focus goes back to its toggle.
  await panel.getByRole("button", { name: "Done with the probe" }).focus()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(toggle).toBeFocused()

  // Over the page on a phone, as a sheet.
  await page.setViewportSize({ width: 375, height: 812 })
  await toggle.click()
  await expect(
    page.getByRole("dialog", { name: "Probe panel" }).getByTestId("probe-panel"),
  ).toContainText("Probe panel over")
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 1280, height: 720 })

  // Not available for the person: its toggle, panel, menu entries and page go at once, and come
  // back the same way. On the home page, whose sidebar lists the workspace's pages.
  await page.goto("/")
  await expect(sidebarEntry(page)).toBeVisible()
  await toggle.click()
  await expect(panel).toBeVisible()
  await post(page, "/api/components/probe/away", { on: true })
  await expect(panel).toHaveCount(0)
  await expect(toggle).toHaveCount(0)
  await expect(sidebarEntry(page)).toHaveCount(0)
  await post(page, "/api/components/probe/away", { on: false })
  await expect(toggle).toBeVisible()
  await expect(sidebarEntry(page)).toBeVisible()
})

test("a component draws the app's actions on its own item, and offers text under a selection", async ({
  page,
}) => {
  // Its note page lists the actions the app has for the note as an event: its own "look" here.
  await page.goto("/x/probe/notes/7")
  const offered = page.getByRole("group", { name: "Actions on this note", exact: true })
  await offered.getByRole("button", { name: "Probe look", exact: true }).click()
  const panel = page.getByRole("complementary", { name: "Probe panel", exact: true })
  await expect(panel.getByText('Asked: {"looked":"Note 7"}')).toBeVisible()
  await page.keyboard.press("Escape")
  // Gone while it is not available, back after.
  await post(page, "/api/components/probe/away", { on: true })
  await expect(offered.getByRole("button")).toHaveCount(0)
  await post(page, "/api/components/probe/away", { on: false })
  await expect(offered.getByRole("button", { name: "Probe look", exact: true })).toBeVisible()

  // Text offered under the selection changes nothing until Replace, which is one undo step.
  const project = await api<{ defaultBoardId: string }>(page.request, "POST", "/api/projects", {
    name: unique("Probe offer project"),
  })
  const task = await api<{ id: string }>(
    page.request,
    "POST",
    `/api/boards/${project.defaultBoardId}/tasks`,
    { title: unique("Probe offer task") },
  )
  await page.goto(`/t/${task.id}`)
  await page.getByRole("button", { name: "Write a comment…", exact: true }).click()
  const comment = page.getByRole("textbox", { name: "New comment" })
  await comment.click()
  await page.keyboard.type("quiet words")
  await page.keyboard.press("ControlOrMeta+a")
  await page
    .getByRole("toolbar", { name: "Formatting", exact: true })
    .getByRole("button", { name: "More actions", exact: true })
    .click()
  await page.getByRole("menuitem", { name: "Probe shout", exact: true }).click()
  const offer = page.getByRole("region", { name: "Probe shout", exact: true })
  await expect(offer).toContainText("QUIET WORDS")
  await expect(comment).toContainText("quiet words")
  await offer.getByRole("button", { name: "Replace", exact: true }).click()
  await expect(comment).toContainText("QUIET WORDS")
  await page.keyboard.press("ControlOrMeta+z")
  await expect(comment).toContainText("quiet words")

  // A refusal is said, with Try again; Discard leaves the text as it was.
  await comment.click()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type("fail loudly")
  await page.keyboard.press("ControlOrMeta+a")
  await page
    .getByRole("toolbar", { name: "Formatting", exact: true })
    .getByRole("button", { name: "More actions", exact: true })
    .click()
  await page.getByRole("menuitem", { name: "Probe shout", exact: true }).click()
  const refused = page.getByRole("region", { name: "Probe shout: no result", exact: true })
  await expect(refused.getByRole("alert")).toHaveText("The probe failed on purpose. Try again.")
  await refused.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(refused).toHaveCount(0)
  await expect(comment).toContainText("fail loudly")
})

test("reloaded offline, its page never says it was turned off, and it comes back with its entry once online", async ({
  page,
  context,
}) => {
  await page.goto("/x/probe")
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  // Controlled by the service worker from the next load on, so an offline reload gets the app.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true)
  const turnedOff = page.getByText(/turned off/i)
  await context.setOffline(true)
  try {
    await page.reload()
    await expect(
      page.getByRole("main").getByText("This page is not available offline."),
    ).toBeVisible()
    await expect(turnedOff).toHaveCount(0)
  } finally {
    await context.setOffline(false)
  }
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible({
    timeout: 20_000,
  })
  await expect(sidebarEntry(page)).toBeVisible()
  await expect(turnedOff).toHaveCount(0)
})

test("turned off while its page is open, it says so, and its places are gone", async ({ page }) => {
  await page.goto("/x/probe")
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  await turnOff(page.request, "probe")
  await expect(page.getByText("Probe was turned off")).toBeVisible()
  await shoot(page, "probe-off")
  await expect(sidebarEntry(page)).toBeHidden()

  await page.goto("/settings/x/probe")
  await expect(page.getByRole("heading", { name: "Not found", level: 1 })).toBeVisible()
})

test("a component without workspace settings has no settings page: it is not found", async ({
  page,
}) => {
  await enableMail(page.request)
  await enableCalendar(page.request)
  for (const id of ["mail", "calendar"]) {
    await page.goto(`/admin/x/${id}`)
    await expect(page.getByRole("heading", { name: "Not found", level: 1 })).toBeVisible()
    await expect(page).toHaveTitle(/^Not found · /)
  }
})
