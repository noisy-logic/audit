import { expect, test, type Page } from "@playwright/test"
import { api, newMember, unique } from "./helpers.ts"

// Everyday things on tasks: the quick add by key, the date picker, and a task one may not open. The
// quick-add field is a text area and the due date a field typed in or picked from its calendar.

interface Project {
  readonly id: string
  readonly slug: string
}
interface Task {
  readonly id: string
  readonly number: number
}

const project = (page: Page) =>
  api<Project>(page.request, "POST", "/api/projects", { name: unique("Flows") })

const createTask = async (page: Page, projectId: string, title: string) => {
  const boards = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${projectId}/boards`,
  )
  return api<Task>(page.request, "POST", `/api/boards/${boards[0]?.id}/tasks`, { title })
}

test("c on the board quick-adds a card in the focused card's column", async ({ page }) => {
  const created = await project(page)
  const first = unique("Focused card")
  await createTask(page, created.id, first)
  await page.goto(`/p/${created.slug}/board`)
  await page.getByRole("button", { name: first, exact: true }).focus()
  await page.keyboard.press("c")
  const input = page.locator(":focus")
  await expect(input).toHaveAttribute("aria-label", /^Add a task to /)
  const column = (await input.getAttribute("aria-label"))!.replace("Add a task to ", "")
  const title = unique("From the c key")
  await input.fill(title)
  await input.press("Enter")
  const lane = page.getByRole("region", { name: column, exact: true })
  await expect(lane.getByRole("button", { name: first, exact: true })).toBeVisible()
  await expect(lane.getByRole("button", { name: title, exact: true })).toBeVisible()
})

test("a task's due date is picked from the app's own date picker, weeks from Monday, and cleared", async ({
  page,
}) => {
  const created = await project(page)
  const item = await createTask(page, created.id, unique("Dated task"))
  await page.goto(`/p/${created.slug}/t/${item.number}`)
  const due = page.getByRole("textbox", { name: "Due date", exact: true })
  await expect(due).toHaveValue("")
  await page.getByRole("button", { name: "Choose date", exact: true }).click()
  const picker = page.getByRole("dialog", { name: "Choose date" })
  await expect(picker.getByRole("columnheader").first()).toHaveText(/Monday/)
  await picker.getByRole("button", { pressed: false }).filter({ hasText: /^15$/ }).first().click()
  await expect(picker).toBeHidden()
  await expect(due).toHaveValue(/\b15\b/)
  const dueAt = async () =>
    (await api<{ dueAt: string | null }>(page.request, "GET", `/api/tasks/${item.id}`)).dueAt
  await expect.poll(dueAt).toMatch(/-15T/)
  await due.click()
  // While edited, the date is in the reader's own numbers, as the error's example asks for.
  await expect(due).toHaveValue(/^\d{1,2}\/15\/\d{4}$/)
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Backspace")
  await expect(due).toHaveValue("")
  await page.keyboard.press("Enter")
  await expect(due).toHaveValue("")
  await expect(due).toBeFocused()
  await expect.poll(dueAt).toBeNull()
})

test("a task without access says so once, and never its title", async ({ page, browser }) => {
  const hiddenProject = await api<Project>(page.request, "POST", "/api/projects", {
    name: unique("Flows"),
    visibility: "restricted",
  })
  const title = unique("Flows hidden task")
  const hiddenTask = await createTask(page, hiddenProject.id, title)
  const member = await newMember(page, browser, "Outsider")
  try {
    const reads: string[] = []
    member.page.on("request", (request) => {
      if (new URL(request.url()).pathname === `/api/tasks/${hiddenTask.id}`)
        reads.push(request.url())
    })
    await member.page.goto(`/p/${hiddenProject.slug}/t/${hiddenTask.number}`)
    await expect(member.page.locator("main")).toContainText(/not found|cannot see/)
    expect(await member.page.locator("main").innerText()).not.toMatch(
      /That item no longer exists[\s\S]*That item no longer exists/,
    )
    await expect(member.page.getByText(title)).toHaveCount(0)
    await member.page.waitForTimeout(1500)
    expect(reads.length).toBeLessThanOrEqual(1)
  } finally {
    await member.context.close()
  }
})
