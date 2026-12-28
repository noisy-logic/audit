/**
 * Home: the person's late and due tasks, what waits for them, their starred and changed projects
 * and what they opened lately; three first steps in an empty workspace; reached by `g h` and the
 * phone's Home tab, and where signing in lands (`helpers.ts`, `sign-in.e2e.ts`).
 */
import { expect, test } from "@playwright/test"
import { sidebarEntry, turnOff, turnOnBundled } from "./components-shared.ts"
import { anotherMember, api, unique } from "./helpers.ts"
import {
  createProject,
  createTask,
  dayFromToday,
  expectAccessible,
  userIdOf,
} from "./home-shared.ts"

test("shows late and due tasks, what waits for the person and their projects; a row opens it", async ({
  page,
  browser,
}) => {
  const project = await createProject(page.request, "Home project")
  const someone = await anotherMember(page, browser)
  try {
    const member = await userIdOf(someone.context.request)
    const late = unique("Late task")
    const soon = unique("Soon task")
    const later = unique("Later task")
    await createTask(page.request, project, late, { assignees: [member], dueAt: dayFromToday(-2) })
    const due = await createTask(page.request, project, soon, {
      assignees: [member],
      dueAt: dayFromToday(1),
    })
    await createTask(page.request, project, later, { assignees: [member], dueAt: dayFromToday(30) })

    const home = someone.page
    await home.goto("/")
    // Greeted by the first name only.
    await expect(home.getByRole("heading", { level: 1 })).toHaveText(
      new RegExp(`, ${someone.name.split(" ")[0]}$`),
    )
    const tasks = home.getByRole("region", { name: "Your tasks" })
    await expect(tasks.getByRole("link", { name: late })).toBeVisible()
    await expect(tasks.getByRole("listitem").filter({ hasText: late })).toContainText("2 days late")
    await expect(tasks.getByRole("listitem").filter({ hasText: soon })).toContainText("Tomorrow")
    // Due in a month: counted, not listed.
    await expect(tasks.getByRole("link", { name: later })).toHaveCount(0)

    // The assignments wait for them, newest first, each named by its task.
    const waiting = home.getByRole("region", { name: "Mentions and replies" })
    await expect(
      waiting.getByRole("link", { name: `Task assigned · ${project.slug}#${due.number} ${soon}` }),
    ).toBeVisible()

    // The project they work in, with what changed.
    await expect(
      home.getByRole("region", { name: "Projects" }).getByRole("link", { name: project.name }),
    ).toBeVisible()

    await tasks.getByRole("link", { name: soon }).click()
    await expect(home).toHaveURL(new RegExp(`/p/${project.slug}/t/${due.number}$`))
    await expect(home.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(soon)

    // A task stays open a moment before it counts as opened, as in v2.1.0 (its project too); then
    // home lists the task among what was opened lately (the project is under Projects).
    await expect
      .poll(
        async () =>
          (
            await api<ReadonlyArray<{ title: string }>>(
              someone.context.request,
              "GET",
              "/api/search/quick?q=",
            )
          ).map((hit) => hit.title),
        { timeout: 10_000 },
      )
      .toEqual(expect.arrayContaining([soon, project.name]))
    // Home again within the app, its recent list read anew.
    await home.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await home.keyboard.press("g")
    await home.keyboard.press("h")
    await expect(home).toHaveURL(/^https?:\/\/[^/]+\/$/)
    const recent = home.getByRole("region", { name: "Recently opened" })
    await expect(recent.getByRole("link", { name: soon })).toBeVisible()
  } finally {
    await someone.context.close()
  }
})

test("a pinned project comes first, under Pinned", async ({ page }) => {
  const project = await createProject(page.request, "Pinned home")
  await page.goto(`/p/${project.slug}/board`)
  await page.getByRole("button", { name: "Pin to the sidebar" }).first().click()
  await page.goto("/")
  await expect(
    page.getByRole("region", { name: "Pinned" }).getByRole("link", { name: project.name }),
  ).toBeVisible()
  await expect(
    page.getByRole("region", { name: "Projects" }).getByRole("link", { name: project.name }),
  ).toHaveCount(0)
})

test("an installed component's section shows on home only while it is on", async ({ page }) => {
  await turnOnBundled(page.request, "probe")
  const text = unique("Home note")
  await api(page.request, "POST", "/api/components/probe/notes", { text })
  await page.goto("/")
  const section = page.getByRole("region", { name: "Latest probe notes" })
  await expect(section.getByRole("heading", { name: "Latest probe notes", level: 2 })).toBeVisible()
  await expect(section).toContainText(text)
  // Like home's own sections, it leads to the page that has the rest: the component's.
  await expect(section.getByRole("link", { name: "Probe" })).toHaveAttribute("href", "/x/probe")

  try {
    await turnOff(page.request, "probe")
    await page.reload()
    await expect(page.getByRole("region", { name: "Your tasks" })).toBeVisible()
    // The list of components is in once the sidebar has lost the probe's entry.
    await expect(sidebarEntry(page)).toHaveCount(0)
    await page.waitForLoadState("networkidle")
    await expect(section).toHaveCount(0)
  } finally {
    await turnOnBundled(page.request, "probe")
  }
})

test("an empty workspace offers three first steps", async ({ page }) => {
  // Nothing to see: no project, no task, no notification.
  await page.route("**/api/projects", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue(),
  )
  await page.route("**/api/notifications?*", (route) => route.fulfill({ json: [] }))
  await page.route("**/api/me/tasks/list?*", (route) =>
    route.fulfill({ json: { groups: [], nextCursor: null, total: 0 } }),
  )
  await page.goto("/")
  const steps = page.getByRole("region", { name: "First steps" })
  await expect(steps.getByRole("listitem")).toHaveCount(3)
  await steps.getByRole("link", { name: "New project" }).click()
  await expect(page).toHaveURL(/\/projects\?new=/)
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible()
})

test("g then h goes home from anywhere, and the sidebar marks it", async ({ page }) => {
  await page.goto("/projects")
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
  await page.locator("body").press("g")
  await page.keyboard.press("h")
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/)
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused()
  await expect(
    page
      .getByRole("navigation", { name: "Workspace", exact: true })
      .getByRole("link", { name: "Home", exact: true }),
  ).toHaveAttribute("aria-current", "page")
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test("the Home and Inbox tabs lead to their pages", async ({ page }) => {
    await page.goto("/projects")
    const tabs = page.getByRole("navigation", { name: "Primary", exact: true })
    await tabs.getByRole("link", { name: "Inbox", exact: true }).click()
    await expect(page).toHaveURL(/\/inbox$/)
    await tabs.getByRole("link", { name: "Home", exact: true }).click()
    await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/)
    await expect(tabs.getByRole("link", { name: "Home", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
  })

  test("home has no serious accessibility violation", async ({ page }) => {
    await expectAccessible(page, "/")
  })
})

test("home has no serious accessibility violation, light and dark", async ({ page }) => {
  await expectAccessible(page, "/")
  await page.evaluate(() => localStorage.setItem("audit.theme", "dark"))
  await expectAccessible(page, "/")
  await expect(page.locator("html")).toHaveClass(/\bdark\b/)
})
