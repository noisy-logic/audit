import { expect, test, type Browser, type Page } from "@playwright/test"
import { api, OWNER_STATE, paragraph, unique } from "./helpers.ts"

// A text saved as a whole, open in two windows: the later save never wipes the earlier one. The
// person sees both and chooses; nothing typed is lost.

interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
}
interface TaskDetail {
  readonly description: unknown
  readonly comments: ReadonlyArray<{ readonly id: string; readonly body: unknown }>
}

const textOf = (doc: unknown) => JSON.stringify(doc)

const setUp = async (page: Page) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Lost edits"),
  })
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: unique("Two windows"),
    description: paragraph("Original line."),
  })
  return { task, path: `/p/${project.slug}/t/${task.number}` }
}

/** A second window of the same person: its own tab storage, as another browser window has. */
const secondWindow = async (browser: Browser) => {
  const context = await browser.newContext({ storageState: OWNER_STATE })
  return { page: await context.newPage(), close: () => context.close() }
}

test("a description saved in another window meanwhile is offered beside mine, and both can be kept", async ({
  page,
  browser,
}) => {
  const { task, path } = await setUp(page)
  const other = await secondWindow(browser)
  try {
    // B starts editing first.
    await other.page.goto(path)
    await other.page.getByRole("button", { name: "Edit description" }).click()
    const late = other.page.getByRole("textbox", { name: "Description" })
    await expect(late).toBeFocused()
    await other.page.keyboard.type(" Added in B.")

    // A edits and saves meanwhile.
    await page.goto(path)
    await page.getByRole("button", { name: "Edit description" }).click()
    await expect(page.getByRole("textbox", { name: "Description" })).toBeFocused()
    await page.keyboard.type(" Second line from A.")
    await page.getByRole("button", { name: "Save description" }).click()
    await expect(page.getByRole("textbox", { name: "Description" })).toHaveCount(0)

    // B saves: never silently over A's text.
    await other.page.getByRole("button", { name: "Save description" }).click()
    const dialog = other.page.getByRole("dialog", {
      name: "This text changed while you were editing",
    })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole("region", { name: "Their version" })).toContainText(
      "Second line from A.",
    )
    await expect(dialog.getByRole("region", { name: "Your version" })).toContainText("Added in B.")
    const saved = () => api<TaskDetail>(page.request, "GET", `/api/tasks/${task.id}`)
    expect(textOf((await saved()).description)).not.toContain("Added in B.")

    await dialog.getByRole("button", { name: "Keep both" }).click()
    await expect(dialog).toHaveCount(0)
    await expect(late).toHaveCount(0)
    await expect.poll(async () => textOf((await saved()).description)).toContain("Added in B.")
    expect(textOf((await saved()).description)).toContain("Second line from A.")
  } finally {
    await other.close()
  }
})

test("a comment edited in two windows: closing the choice keeps my text, Keep mine saves it", async ({
  page,
  browser,
}) => {
  const { task, path } = await setUp(page)
  await api(page.request, "POST", `/api/tasks/${task.id}/comments`, {
    body: paragraph("First take."),
  })
  const other = await secondWindow(browser)
  const comment = (where: Page) =>
    where.getByRole("article", { name: /^Comment by / }).filter({ hasText: "First take." })
  try {
    await other.page.goto(path)
    await comment(other.page).getByRole("button", { name: "Edit", exact: true }).click()
    const late = other.page.getByRole("textbox", { name: "Edit comment" })
    await expect(late).toBeFocused()
    await other.page.keyboard.type(" Mine from B.")

    await page.goto(path)
    await comment(page).getByRole("button", { name: "Edit", exact: true }).click()
    await expect(page.getByRole("textbox", { name: "Edit comment" })).toBeFocused()
    await page.keyboard.type(" Theirs from A.")
    await page.getByRole("button", { name: "Save comment" }).click()
    await expect(page.getByRole("textbox", { name: "Edit comment" })).toHaveCount(0)

    await other.page.getByRole("button", { name: "Save comment" }).click()
    const dialog = other.page.getByRole("dialog", {
      name: "This text changed while you were editing",
    })
    await expect(dialog).toBeVisible()
    // Closing goes back to the text, as typed.
    await other.page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(late).toContainText("Mine from B.")
    await other.page.getByRole("button", { name: "Save comment" }).click()
    await dialog.getByRole("button", { name: "Keep mine" }).click()
    await expect(late).toHaveCount(0)
    const body = async () =>
      textOf(
        (await api<TaskDetail>(page.request, "GET", `/api/tasks/${task.id}`)).comments[0]?.body,
      )
    await expect.poll(body).toContain("Mine from B.")
    expect(await body()).not.toContain("Theirs from A.")
  } finally {
    await other.close()
  }
})
