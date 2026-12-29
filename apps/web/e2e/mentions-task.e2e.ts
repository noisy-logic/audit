import { expect, test, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"

// The pickers in a task description, by keyboard only: `@` people and items, `#` a task of the
// project by number, `#` tags (`[[` is covered by `test/editor.test.tsx`). The chat and doc halves of
// `mentions.e2e.ts` wait for their screens.

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly number: number
  readonly title: string
}

const setUp = async (page: Page) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Picker project"),
  })
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const create = (title: string) =>
    api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, { title })
  const target = await create(unique("Picked target"))
  const host = await create(unique("Task with links"))
  await page.goto(`/p/${project.slug}/t/${host.number}`)
  // Keyboard only: focus the button and open the editor with Enter.
  await page.getByRole("button", { name: "Add a description…" }).focus()
  await page.keyboard.press("Enter")
  const editor = page.getByRole("textbox", { name: "Description" })
  await expect(editor).toBeFocused()
  return { project, target, editor }
}

/** The option the editor names as highlighted, which a screen reader reads. */
const activeOption = (page: Page) =>
  page.evaluate(() => {
    const id = document.activeElement?.getAttribute("aria-activedescendant")
    return id === null || id === undefined
      ? null
      : (document.getElementById(id)?.textContent ?? null)
  })

const save = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(page.getByRole("textbox", { name: "Description" })).toHaveCount(0)
}

test("@ finds a task by keyboard; the saved chip opens it", async ({ page }) => {
  const { project, target, editor } = await setUp(page)
  await page.keyboard.type(`See @${target.title.split(" ").at(-1)}`, { delay: 10 })
  const list = page.getByRole("listbox", { name: "Mention" })
  const option = list.getByRole("option", { name: new RegExp(target.title) })
  await expect(option).toBeVisible({ timeout: 15_000 })
  await expect(editor).toHaveAttribute("aria-controls", (await list.getAttribute("id")) ?? "")
  // The type tabs move with Alt+→; the highlighted option is the one the editor names.
  await page.keyboard.press("Alt+ArrowRight")
  await expect(page.getByRole("tab", { name: "People", selected: true })).toBeVisible()
  await page.keyboard.press("Alt+ArrowLeft")
  await expect(option).toBeVisible({ timeout: 15_000 })
  expect(await activeOption(page)).toContain(target.title)
  await page.keyboard.press("Enter")
  await expect(list).toHaveCount(0)
  await save(page)

  const href = `/p/${project.slug}/t/${target.number}`
  const chip = page.locator(`.rich-text a[href="${href}"]`)
  await expect(chip).toContainText(target.title)
  await chip.click()
  await expect(page).toHaveURL(new RegExp(`${href}$`))
})

test("# and the number links a task of the project, chosen by keyboard", async ({ page }) => {
  const { project, target } = await setUp(page)
  const href = `/p/${project.slug}/t/${target.number}`

  await page.keyboard.type(`Blocked by #${target.number}`, { delay: 10 })
  const tasks = page.getByRole("listbox", { name: "Tags" })
  await expect(tasks.getByRole("option", { name: new RegExp(target.title) })).toBeVisible({
    timeout: 15_000,
  })
  await page.keyboard.press("Enter")
  await expect(tasks).toHaveCount(0)

  await expect(
    page.getByRole("textbox", { name: "Description" }).locator(`a[href="${href}"]`).first(),
  ).toBeVisible()
  // Saving straight after the pick closes the editor and keeps the link.
  await save(page)
  await expect(page.locator(`.rich-text a[href="${href}"]`).first()).toBeVisible()
})

test("[[ with a project and a number links its task; the typing goes on in the text", async ({
  page,
}) => {
  const { project, target, editor } = await setUp(page)
  const href = `/p/${project.slug}/t/${target.number}`
  await page.keyboard.type(`Also [[${project.slug}#${target.number}`, { delay: 10 })
  const links = page.getByRole("listbox", { name: "Link" })
  const option = links.getByRole("option", { name: new RegExp(target.title) })
  await expect(option).toBeVisible({ timeout: 15_000 })
  // The project's row comes first; the arrows reach the task, which the editor names.
  await expect
    .poll(async () => {
      if ((await activeOption(page))?.includes(target.title) === true) return true
      await page.keyboard.press("ArrowDown")
      return false
    })
    .toBe(true)
  await page.keyboard.press("Tab")
  await expect(links).toHaveCount(0)
  await page.keyboard.type("done", { delay: 10 })
  await expect(editor).toContainText("done")
  await expect(editor).not.toContainText("]]")
  await save(page)
  await expect(page.locator(`.rich-text a[href="${href}"]`)).toHaveCount(1)
})

test("#tag typed in a description makes a tag; the # menu offers it again", async ({ page }) => {
  await setUp(page)
  const area = `e2e${Date.now().toString(36)}`
  await page.keyboard.type(`Plan for #${area.toUpperCase()}/Plan `, { delay: 10 })
  const body = page.getByRole("textbox", { name: "Description" })
  await expect(body.locator(`[data-tag][data-path="${area}/plan"]`)).toHaveText(`#${area}/plan`)
  await save(page)

  await page.getByRole("button", { name: "Edit description" }).focus()
  await page.keyboard.press("Enter")
  await expect(body).toBeFocused()
  await page.keyboard.type(` and #${area.slice(0, -2)}`, { delay: 10 })
  const menu = page.getByRole("listbox", { name: "Tags" })
  await expect(menu.getByRole("option").first()).toContainText(`#${area}`, { timeout: 15_000 })
  await page.keyboard.press("Enter")
  await expect(body.locator(`[data-tag][data-path^="${area}"]`)).toHaveCount(2)
})
