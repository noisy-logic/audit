import { expect, test, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

const SPACE_ID = "018f0000-0000-7000-8000-000000000001"

interface CreatedDoc {
  readonly id: string
  readonly title: string
}

const importDoc = (page: Page, title: string, markdown: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs/import", {
    parentId: SPACE_ID,
    title,
    markdown,
  })

const tabs = (page: Page) => page.getByRole("navigation", { name: "Open docs", exact: true })

test("a link opens in the same tab, and Back and Forward walk the tab's history", async ({
  page,
}) => {
  const target = await importDoc(page, unique("History target"), "Arrived.")
  const source = await importDoc(page, unique("History source"), `Go to [[${target.title}]].`)
  await page.goto(`/docs/${source.id}`)
  await page.locator(".ProseMirror").first().locator("a[data-link-chip]").first().click()
  await expect(page).toHaveURL(new RegExp(`/docs/${target.id}`))
  await expect(tabs(page).getByRole("link", { name: target.title })).toBeVisible()
  await expect(tabs(page).getByRole("link", { name: source.title })).toHaveCount(0)

  await page.getByRole("button", { name: "Navigate back" }).click()
  await expect(page).toHaveURL(new RegExp(`/docs/${source.id}`))
  await page.getByRole("button", { name: "Navigate forward" }).click()
  await expect(page).toHaveURL(new RegExp(`/docs/${target.id}`))
})

test("a pinned tab keeps its doc: a link followed in it opens a new tab", async ({ page }) => {
  const target = await importDoc(page, unique("Pin target"), "Here.")
  const source = await importDoc(page, unique("Pin source"), `See [[${target.title}]].`)
  await page.goto(`/docs/${source.id}`)
  await tabs(page).getByRole("link", { name: source.title }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click()
  await expect(tabs(page).getByRole("button", { name: `Unpin ${source.title}` })).toBeVisible()

  await page.locator(".ProseMirror").first().locator("a[data-link-chip]").first().click()
  await expect(page).toHaveURL(new RegExp(`/docs/${target.id}`))
  await expect(tabs(page).getByRole("link", { name: source.title })).toBeVisible()
  await expect(tabs(page).getByRole("link", { name: target.title })).toBeVisible()
})

test("+ opens a new tab that creates a note; a tab splits down from its menu", async ({ page }) => {
  const first = await importDoc(page, unique("Split down main"), "Main text.")
  const second = await importDoc(page, unique("Split down other"), "Other text.")
  await page.goto(`/docs/${second.id}`)
  await expect(page.locator(".ProseMirror").first()).toBeVisible()
  await page.goto(`/docs/${first.id}`)
  await expect(page.locator(".ProseMirror").first()).toContainText("Main text.")

  await tabs(page).getByRole("link", { name: second.title }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Split down", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`split=${second.id}`))
  const editors = page.locator(".ProseMirror")
  await expect(editors).toHaveCount(2)
  const [top, bottom] = await Promise.all([
    editors.nth(0).boundingBox(),
    editors.nth(1).boundingBox(),
  ])
  if (top === null || bottom === null) throw new Error("editors not laid out")
  expect(bottom.y).toBeGreaterThan(top.y + top.height / 2)
  await page.getByRole("button", { name: "Close split", exact: true }).click()
  await expect(editors).toHaveCount(1)

  await tabs(page).getByRole("button", { name: "New tab" }).click()
  await expect(page.getByRole("heading", { name: "No doc open" })).toBeVisible()
  await expect(tabs(page).locator("[aria-current=page]", { hasText: "New tab" })).toBeVisible()
  await page
    .getByRole("button", { name: "New doc", exact: true })
    .filter({ hasText: "New doc" })
    .click()
  const title = page.getByRole("textbox", { name: "Doc title" })
  await expect(title).toHaveValue("Untitled")
  await expect(title).toBeFocused()
  await page.keyboard.type("Fresh note")
  await page.keyboard.press("Enter")
  await expect(tabs(page).getByRole("link", { name: "Fresh note" })).toBeVisible()
})

test("with many tabs open, each keeps a readable part of its title and the row scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  const docs: CreatedDoc[] = []
  for (let n = 0; n < 12; n++) docs.push(await importDoc(page, unique(`Crowded tab ${n}`), "Text."))
  for (const doc of docs) {
    await page.goto(`/docs/${doc.id}`)
    await expect(tabs(page).getByRole("link", { name: doc.title })).toBeVisible()
  }
  const widths = await tabs(page)
    .getByRole("link")
    .evaluateAll((links) => links.map((link) => link.querySelector("span")?.clientWidth ?? 0))
  expect(widths.length).toBeGreaterThanOrEqual(12)
  for (const width of widths) expect(width).toBeGreaterThanOrEqual(56)
  // The open one is scrolled into view.
  await expect(tabs(page).getByRole("link", { name: docs.at(-1)?.title ?? "" })).toBeInViewport()
})
