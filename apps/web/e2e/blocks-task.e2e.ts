import { expect, test, type Locator, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"

// The task half of `blocks.e2e.ts`: math and a hostile Mermaid diagram in a task description, while
// written and once saved. Reading mode and the fold toggle's place belong to the docs screen.

declare global {
  interface Window {
    __xss?: number
  }
}

interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly number: number
}

/** Nothing in `diagram` can run script, link out or load from elsewhere. */
const expectInert = async (page: Page, diagram: Locator) => {
  expect(await page.evaluate(() => window.__xss)).toBeUndefined()
  await expect(page.locator(".rich-text img")).toHaveCount(0)
  await expect(diagram.locator("foreignObject, a, script, image")).toHaveCount(0)
  const styles = await diagram.locator("style").allTextContents()
  expect(styles.join("\n")).not.toContain("evil.example")
  const handlers = await diagram.evaluate((svg) =>
    [...svg.querySelectorAll("*")].flatMap((element) =>
      [...element.attributes]
        .map((attribute) => attribute.name)
        .filter((name) => name.startsWith("on")),
    ),
  )
  expect(handlers).toEqual([])
}

test("typed $$ math and a mermaid block render in a description, and a hostile diagram stays inert", async ({
  page,
}) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: unique("Blocks project") },
  )
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: unique("Task with formulas"),
  })
  await page.goto(`/p/${project.slug}/t/${task.number}`)
  await page.getByRole("button", { name: "Add a description…" }).click()
  const editor = page.getByRole("textbox", { name: "Description" })
  await expect(editor).toBeFocused()

  await page.keyboard.type("$$", { delay: 10 })
  await page.keyboard.press("Enter")
  const source = page.getByRole("textbox", { name: "Formula (TeX)" })
  await expect(source).toBeFocused()
  await source.pressSequentially("\\int_0^1 x^2\\,dx = \\frac{1}{3}", { delay: 5 })
  await source.press("Control+Enter")
  await expect(editor.locator(".math-block .katex-display")).toBeVisible()
  await page.keyboard.type("Area is $\\pi r^2$ today", { delay: 10 })
  await expect(editor.locator(".math-inline .katex")).toBeVisible()

  await page.keyboard.press("Enter")
  await page.keyboard.type("```mermaid", { delay: 10 })
  await page.keyboard.press("Enter")
  const lines = [
    '%%{init: {"securityLevel": "loose", "flowchart": {"htmlLabels": true}, "themeCSS": ".node rect { fill: url(https://evil.example/x.png) }"}}%%',
    "graph TD",
    '  A["<img src=x onerror=window.__xss=1>"] --> B[Done]',
    '  click A href "javascript:window.__xss=2"',
  ]
  for (const [index, line] of lines.entries()) {
    if (index > 0) await page.keyboard.press("Enter")
    await page.keyboard.type(line, { delay: 2 })
  }
  await page.getByRole("button", { name: "Show diagram" }).click()
  const drawn = editor.locator(".mermaid-preview .mermaid-diagram svg")
  await expect(drawn).toBeVisible({ timeout: 15_000 })
  await expect(drawn).toContainText("Done")
  await expectInert(page, drawn)

  await page.getByRole("button", { name: "Save description" }).click()
  await expect(editor).toHaveCount(0)
  const saved = page
    .locator(".rich-text")
    .filter({ has: page.locator(".math-block") })
    .first()
  await expect(saved.locator(".math-block .katex-display")).toBeVisible()
  await expect(saved.locator(".math-inline .katex")).toBeVisible()
  const shown = saved.locator(".mermaid-diagram svg")
  await expect(shown).toBeVisible({ timeout: 15_000 })
  await expect(shown).toContainText("Done")
  await expect(page.getByRole("button", { name: "Edit diagram source" })).toHaveCount(0)
  await expectInert(page, shown)
})
