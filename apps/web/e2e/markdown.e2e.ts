import { expect, test, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"
import { expectRendered, LINES, typeMarkdown } from "./support/markdown.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface CreatedDoc {
  readonly id: string
}

const createProject = async (page: Page) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Markdown project"),
  })
  return { slug: project.slug, id: project.id }
}

test("Markdown typed in a doc renders as formatting with a clickable link", async ({ page }) => {
  const project = await createProject(page)
  const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Typed Markdown"),
  })
  const boardPath = `/p/${project.slug}/board`
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror.rich-text").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await typeMarkdown(page, LINES(boardPath))

  await expectRendered(editor, boardPath)

  // Reading mode: the same rendering, and a click on the link navigates inside the app.
  await page.getByRole("button", { name: /^Switch to reading view/ }).click()
  await expect(editor).toHaveAttribute("contenteditable", "false")
  const link = await expectRendered(editor, boardPath)
  await link.click()
  await expect(page).toHaveURL(new RegExp(`${boardPath}$`))
})
