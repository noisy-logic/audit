import { expect, test, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"
import { expectRendered, LINES, typeMarkdown } from "./support/markdown.ts"

// The task half of `markdown.e2e.ts`; the doc half waits for the docs screen.

interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
}

const createProject = async (page: Page) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique("Markdown project") },
  )
  return { slug: project.slug, id: project.id }
}

test("Markdown typed in a task description renders after saving", async ({ page }) => {
  const project = await createProject(page)
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: unique("Task with Markdown"),
  })
  const boardPath = `/p/${project.slug}/board`
  await page.goto(`/p/${project.slug}/t/${task.number}`)

  // Opening the editor puts the caret in it; Cancel gives focus back to the button.
  const add = page.getByRole("button", { name: "Add a description…" })
  await add.click()
  const editor = page.getByRole("textbox", { name: "Description" })
  await expect(editor).toBeFocused()
  await page
    .getByRole("region", { name: "Description", exact: true })
    .getByRole("button", { name: "Cancel", exact: true })
    .click()
  await expect(add).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(editor).toBeFocused()
  await typeMarkdown(page, LINES(boardPath))
  await expectRendered(editor, boardPath)
  await page.getByRole("button", { name: "Save description" }).click()

  // The saved description is rendered read-only by the shared renderer.
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Edit description" })).toBeFocused()
  const rendered = page.locator(".rich-text", { has: page.locator("h2") }).first()
  const link = await expectRendered(rendered, boardPath)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`${boardPath}$`))
})
