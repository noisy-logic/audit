import { expect, test, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

const SPACE_ID = "018f0000-0000-7000-8000-000000000001"

const importDoc = (page: Page, title: string, markdown: string) =>
  api<{ readonly id: string; readonly title: string }>(page.request, "POST", "/api/docs/import", {
    parentId: SPACE_ID,
    title: unique(title),
    markdown,
  })

const sideTab = (page: Page, name: string) =>
  page.getByRole("tablist", { name: "Side pane" }).getByRole("tab", { name, exact: true })

test("history: named versions with who and when, a readable diff, and restore", async ({
  page,
}) => {
  const doc = await importDoc(page, "History", "Alpha line.")
  const exported = async () => (await page.request.get(`/api/docs/${doc.id}/export/md`)).text()
  await page.goto(`/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toContainText("Alpha line.")
  await sideTab(page, "History").click()
  const panel = page.getByRole("tabpanel", { name: "History" })

  await panel.getByRole("textbox", { name: "Version name" }).fill("First draft")
  await panel.getByRole("button", { name: "Save version" }).click()
  const versions = panel.getByRole("list", { name: "Versions" })
  await expect(versions.getByRole("button", { name: /First draft/ })).toContainText("Olivia Owner")

  await editor.getByText("Alpha line.").click()
  await page.keyboard.press("End")
  await page.keyboard.press("Enter")
  await page.keyboard.type("Beta line.")
  await expect.poll(exported, { timeout: 30_000 }).toContain("Beta line.")
  await panel.getByRole("textbox", { name: "Version name" }).fill("Second draft")
  await panel.getByRole("button", { name: "Save version" }).click()

  // The newer version shows what it added since the one before.
  await versions.getByRole("button", { name: /Second draft/ }).click()
  const dialog = page.getByRole("dialog", { name: "Second draft" })
  const changes = dialog.getByRole("list", { name: "Changes" })
  await expect(changes.getByRole("listitem").filter({ hasText: "Added:" })).toHaveText(
    /Beta line\./,
  )
  await expect(changes.getByRole("listitem").filter({ hasText: "Alpha line." })).not.toContainText(
    "Added:",
  )
  // The doc behind the dialog keeps its text: the dialog only reads the versions.
  await expect(editor).toContainText("Beta line.")
  await expect(editor).toBeVisible()
  await dialog.getByText("Whole version", { exact: true }).click()
  await expect(dialog.getByRole("radio", { name: "Whole version" })).toBeChecked()
  await expect(dialog.getByText("Beta line.")).toBeVisible()
  await dialog.getByRole("button", { name: "Close", exact: true }).first().click()
  await expect(dialog).toHaveCount(0)

  // Restoring the first draft takes the text back, after keeping the text it replaces.
  await versions.getByRole("button", { name: /First draft/ }).click()
  await page
    .getByRole("dialog", { name: "First draft" })
    .getByRole("button", { name: "Restore this version" })
    .click()
  await page
    .getByRole("alertdialog", { name: "Restore this version?" })
    .getByRole("button", { name: "Restore", exact: true })
    .click()
  await expect(editor).not.toContainText("Beta line.", { timeout: 20_000 })
  await expect(editor).toContainText("Alpha line.")
  await expect(versions.getByRole("button", { name: /Before restoring a version/ })).toBeVisible()
})

test("comments on a selection: highlighted, jump both ways, reply, resolve, reopen, and orphaned", async ({
  page,
}) => {
  const doc = await importDoc(page, "Comments", "Alpha beta gamma")
  await page.goto(`/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toContainText("Alpha beta gamma")

  // Select the last word and comment on it.
  await editor.getByText("Alpha beta gamma").click()
  await page.keyboard.press("End")
  await page.keyboard.press("ControlOrMeta+Shift+ArrowLeft")
  await page.keyboard.press("ControlOrMeta+Alt+m")
  const panel = page.getByRole("tabpanel", { name: "Comments" })
  const draft = panel.getByRole("region", { name: "New comment" })
  await expect(draft).toContainText("gamma")
  await draft.getByRole("textbox", { name: "Comment on the selected text" }).click()
  await page.keyboard.type("Check this word")
  await page.keyboard.press("Enter")

  const open = panel.getByRole("list", { name: "Open comments" })
  const thread = open.getByRole("listitem", { name: /^Comment by / }).first()
  await expect(thread).toContainText("Check this word")
  const highlight = editor.locator("[data-comment-id]")
  await expect(highlight).toHaveText("gamma")

  // Text to comment, and comment to text.
  await sideTab(page, "Outline").click()
  await highlight.click()
  await expect(panel.getByRole("listitem", { name: /^Comment by / }).first()).toBeFocused()
  await panel.getByRole("button", { name: "Show in the text: gamma" }).click()
  await expect(editor).toBeFocused()

  // A reply, then resolve: the highlight goes; reopen brings it back.
  await thread.getByRole("button", { name: "Reply", exact: true }).click()
  await thread.getByRole("textbox", { name: "Reply" }).click()
  await page.keyboard.type("Fixed now")
  await page.keyboard.press("Enter")
  await expect(thread.getByRole("list", { name: "Replies" })).toContainText("Fixed now")
  await thread.getByRole("button", { name: "Resolve", exact: true }).click()
  await expect(panel.getByText("No open comments.")).toBeVisible()
  await expect(highlight).toHaveCount(0)
  await panel.getByRole("button", { name: "Show 1 resolved comment" }).click()
  await panel
    .getByRole("list", { name: "Resolved comments" })
    .getByRole("button", { name: "Reopen", exact: true })
    .click()
  await expect(highlight).toHaveText("gamma")

  // The commented text goes: the comment stays, and says so.
  await editor.getByText("Alpha beta").click()
  await page.keyboard.press("End")
  await page.keyboard.press("ControlOrMeta+Shift+ArrowLeft")
  await page.keyboard.press("Backspace")
  await expect(highlight).toHaveCount(0)
  await expect(open).toContainText("The text this comment was on was removed.")
})
