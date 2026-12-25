import { expect, test } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

const SPACE_ID = "018f0000-0000-7000-8000-000000000001"

interface CreatedDoc {
  readonly id: string
  readonly title: string
}

test("split panes open by keyboard or by dragging a tab, and come back after a reload", async ({
  page,
}) => {
  const first = await api<CreatedDoc>(page.request, "POST", "/api/docs", {
    parentId: SPACE_ID,
    title: unique("Split left"),
  })
  const second = await api<CreatedDoc>(page.request, "POST", "/api/docs", {
    parentId: SPACE_ID,
    title: unique("Split right"),
  })
  await page.goto(`/docs/${second.id}`)
  await expect(page.locator(".ProseMirror").first()).toBeVisible()
  await page.goto(`/docs/${first.id}`)
  await expect(page.locator(".ProseMirror").first()).toBeVisible()

  // Ctrl/⌘+Alt+\ opens the last other tab beside the main doc, and closes the split again.
  await page.locator(".ProseMirror").first().press("ControlOrMeta+Alt+Backslash")
  await expect(page).toHaveURL(new RegExp(`split=${second.id}`))
  await expect(page.locator(".ProseMirror")).toHaveCount(2)
  await page.locator(".ProseMirror").first().press("ControlOrMeta+Alt+Backslash")
  await expect(page).not.toHaveURL(/split=/)
  await expect(page.locator(".ProseMirror")).toHaveCount(1)

  // Dragging a tab to the editor's right edge opens it to the side.
  const tabs = page.getByRole("navigation", { name: "Open documents" })
  const tab = tabs.getByRole("link", { name: second.title })
  await tab.hover()
  await page.mouse.down()
  const zone = page.getByText("Drop to open to the side", { exact: true })
  await page.mouse.move(10, 10)
  await expect(zone).toBeVisible()
  await zone.hover()
  await page.mouse.up()
  await expect(page).toHaveURL(new RegExp(`split=${second.id}`))

  // The split is remembered with the tabs.
  await page.goto(`/docs/${first.id}`)
  await expect(page).toHaveURL(new RegExp(`split=${second.id}`))
  await expect(page.locator(".ProseMirror")).toHaveCount(2)
})

test("one doc in both panes: typing shows in both, undo stays in its pane, no second caret of yours", async ({
  page,
}) => {
  const doc = await api<CreatedDoc>(page.request, "POST", "/api/docs", {
    parentId: SPACE_ID,
    title: unique("Split same"),
  })
  await page.goto(`/docs/${doc.id}?split=${doc.id}`)
  const [left, right] = [page.locator(".ProseMirror").first(), page.locator(".ProseMirror").nth(1)]
  await expect(page.locator(".ProseMirror")).toHaveCount(2)
  const mine = unique("left words")
  const theirs = unique("right words")
  await left.click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.type(mine)
  await right.click()
  await page.keyboard.press("ControlOrMeta+End")
  await page.keyboard.press("Enter")
  await page.keyboard.type(theirs)
  await expect(left).toContainText(theirs)
  await expect(right).toContainText(mine)
  // Both panes are one person on one connection: neither draws the other as someone else.
  await expect(page.locator(".collaboration-carets__caret")).toHaveCount(0)

  await left.click()
  await page.keyboard.press("ControlOrMeta+z")
  await expect(left).not.toContainText(mine)
  await expect(left).toContainText(theirs)
  await expect(right).toContainText(theirs)
})
