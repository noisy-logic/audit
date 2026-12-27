import { expect, test, type Page } from "@playwright/test"
import { CALENDAR_API, api, enableCalendar, newMember, unique } from "./helpers.ts"

interface Project {
  readonly id: string
  readonly slug: string
}
interface Task {
  readonly id: string
  readonly number: number
  readonly ref: string
  readonly title: string
  readonly version: number
}

const project = async (page: Page, visibility?: "restricted") => {
  return api<Project>(page.request, "POST", "/api/projects", {
    name: unique("Flows"),
    ...(visibility === undefined ? {} : { visibility }),
  })
}

const task = async (page: Page, projectId: string, title: string) => {
  const boards = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${projectId}/boards`,
  )
  return api<Task>(page.request, "POST", `/api/boards/${boards[0]?.id}/tasks`, { title })
}

/** Requests the page makes to `path` (exactly, without the query). */
const countRequests = (page: Page, path: string) => {
  const seen: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === path) seen.push(request.method())
  })
  return seen
}

test.describe("what cannot be opened says so once", () => {
  // The event is in calendar.e2e.ts, the channel in everyday-chat.e2e.ts.
  test("a task without access", async ({ page, browser }) => {
    const hiddenProject = await project(page, "restricted")
    const hiddenTask = await task(page, hiddenProject.id, unique("Flows hidden task"))
    const member = await newMember(page, browser, "Outsider")
    const { page: guest } = member
    try {
      const taskReads = countRequests(guest, `/api/tasks/${hiddenTask.id}`)
      await guest.goto(`/p/${hiddenProject.slug}/t/${hiddenTask.number}`)
      await expect(guest.locator("main")).toContainText(/not found|cannot see/)
      expect(await guest.locator("main").innerText()).not.toMatch(
        /That item no longer exists[\s\S]*That item no longer exists/,
      )
      await expect(guest.getByText(hiddenTask.title)).toHaveCount(0)
      await guest.waitForTimeout(1500)
      expect(taskReads.length).toBeLessThanOrEqual(1)

    } finally {
      await member.context.close()
    }
  })
})

test.describe("everyday flows", () => {
  test("c on the board quick-adds a card in the focused column", async ({ page }) => {
    const created = await project(page)
    await page.goto(`/p/${created.slug}/board`)
    const todo = page.getByRole("region", { name: "To do", exact: true })
    await expect(todo).toBeVisible()
    await page.locator("body").press("c")
    const input = page.locator(`input[aria-label^="Add a task to "]:focus`)
    await expect(input).toHaveCount(1)
    const title = unique("From the c key")
    await input.fill(title)
    await input.press("Enter")
    await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible()
  })

  test("a click on an empty month cell starts an event on that day", async ({ page }) => {
    await enableCalendar(page.request)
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
})

test("a task's due date is picked from the app's own date picker, weeks from Monday, and cleared", async ({
  page,
}) => {
  const created = await project(page)
  const item = await task(page, created.id, unique("Dated task"))
  await page.goto(`/p/${created.slug}/t/${item.number}`)
  const due = page.getByRole("button", { name: "Due date", exact: true })
  await expect(due).toHaveText("None")
  await due.click()
  const picker = page.getByRole("dialog", { name: "Choose a date" })
  await expect(picker.getByRole("columnheader").first()).toHaveAttribute("abbr", "Monday")
  await picker.getByRole("button", { pressed: false }).filter({ hasText: /^15$/ }).first().click()
  await expect(due).toHaveText(/\b15\b/)
  await expect
    .poll(
      async () =>
        (await api<{ dueAt: string | null }>(page.request, "GET", `/api/tasks/${item.id}`)).dueAt,
    )
    .toMatch(/-15T/)
  await due.click()
  await picker.getByRole("button", { name: "Clear", exact: true }).click()
  await expect(due).toHaveText("None")
  await expect(due).toBeFocused()
})
