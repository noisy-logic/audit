import { expect, test, type Page } from "@playwright/test"
import { anotherMember, api, unique } from "./helpers.ts"

// A link chip in a task description: its preview on hover and on focus, closed by Escape, never
// for an item the reader may not see; and its menu, by right click and by keyboard.

interface Project {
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
  readonly version: number
}

/** A link to a task, as the editor stores it: the target and its ref as last known. */
const taskLink = (slug: string, task: CreatedTask) => ({
  type: "wikilink",
  attrs: {
    targetType: "task",
    targetId: task.id,
    anchor: null,
    alias: null,
    title: `${slug}#${task.number}`,
  },
})

const projectWithTask = async (page: Page, name: string, options: object = {}) => {
  const project = await api<Project>(page.request, "POST", "/api/projects", {
    name: unique(name),
    ...options,
  })
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const create = (title: string, fields: object = {}) =>
    api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, { title, ...fields })
  return { project, create }
}

/**
 * A task whose description links a task of its project and one of a restricted project; the
 * project lets every member comment.
 */
const setUp = async (page: Page) => {
  const open = await projectWithTask(page, "Preview project", { memberRole: "commenter" })
  // A due date: the preview names it, which nothing else on the page does.
  const target = await open.create(unique("Preview target"), {
    dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
  })
  const hidden = await projectWithTask(page, "Hidden project", { visibility: "restricted" })
  const secretTitle = unique("Secret plan")
  const secret = await hidden.create(secretTitle)
  const host = await open.create(unique("Task with previews"))
  await api(page.request, "PATCH", `/api/tasks/${host.id}`, {
    version: host.version,
    description: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Blocked by " },
            taskLink(open.project.slug, target),
            { type: "text", text: " and by " },
            taskLink(hidden.project.slug, secret),
            { type: "text", text: "." },
          ],
        },
      ],
    },
  })
  return {
    project: open.project,
    target,
    secretTitle,
    path: `/p/${open.project.slug}/t/${host.number}`,
  }
}

/** The preview of a task: its state line with the due date, which only the preview shows. */
const preview = (page: Page) => page.getByText(/ · Due /)

test("a task link previews its task on hover and on focus; Escape closes it and keeps focus", async ({
  page,
}) => {
  const { project, target, path } = await setUp(page)
  await page.goto(path)
  const chip = page.locator(
    `.rich-text a[data-link-chip][href="/p/${project.slug}/t/${target.number}"]`,
  )
  await expect(chip).toHaveText(`#${target.number} ${target.title}`)

  // The pointer resting on the link opens the preview; leaving the link closes it.
  await chip.hover()
  await expect(preview(page)).toBeVisible()
  await expect(page.getByText(target.title, { exact: true })).toBeVisible()
  await page.mouse.move(0, 0)
  await expect(preview(page)).toHaveCount(0)

  // Focus on the link opens it too; Escape closes it and focus stays on the link.
  await chip.focus()
  await expect(preview(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(preview(page)).toHaveCount(0)
  await expect(chip).toBeFocused()
  // The preview is a glance: Enter still follows the link.
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/t/${target.number}$`))
})

test("a link to a task the reader may not see shows Restricted item, with no preview", async ({
  page,
  browser,
}) => {
  const { path, secretTitle } = await setUp(page)
  const someone = await anotherMember(page, browser)
  try {
    const reader = someone.page
    await reader.goto(path)
    const restricted = reader.locator(".rich-text [data-restricted]")
    await expect(restricted).toHaveText("Restricted item")
    // Not a link: nothing to follow, focus or preview.
    await expect(restricted.locator("xpath=ancestor-or-self::a")).toHaveCount(0)
    await restricted.hover()
    await reader.waitForTimeout(1000)
    await expect(reader.getByText("Restricted item")).toHaveCount(1)
    await expect(reader.locator("body")).not.toContainText(secretTitle)
    // The other link still previews for the reader.
    await reader.locator(".rich-text a[data-link-chip]").hover()
    await expect(preview(reader)).toBeVisible()
    await expect(reader.locator("body")).not.toContainText(secretTitle)
  } finally {
    await someone.context.close()
  }
})

test("a link chip's menu opens, copies and follows the link, by mouse and by keyboard", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const { project, target, path } = await setUp(page)
  const href = `/p/${project.slug}/t/${target.number}`
  await page.goto(path)
  const chip = page.locator(`.rich-text a[data-link-chip][href="${href}"]`)

  // Right click: the link's actions, not the browser's menu.
  await chip.click({ button: "right" })
  const menu = page.getByRole("menu", { name: "Link actions" })
  await expect(menu.getByRole("menuitem")).toHaveText(["Open", "Open in new tab", "Copy link"])
  await menu.getByRole("menuitem", { name: "Copy link" }).click()
  await expect(menu).toHaveCount(0)
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    new URL(href, page.url()).href,
  )

  // Text that is not a chip keeps the browser's own menu: no Link actions.
  await page
    .locator(".rich-text p")
    .first()
    .click({ button: "right", position: { x: 2, y: 2 } })
  await expect(menu).toHaveCount(0)
  await page.keyboard.press("Escape")

  // Shift+F10 on the focused chip opens the menu on its first item; Escape returns to the chip.
  await chip.focus()
  await page.keyboard.press("Shift+F10")
  await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(menu).toHaveCount(0)
  await expect(chip).toBeFocused()

  // Open, chosen by keyboard, follows the link in place.
  await page.keyboard.press("Shift+F10")
  await expect(menu.getByRole("menuitem", { name: "Open", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`${href}$`))
})
