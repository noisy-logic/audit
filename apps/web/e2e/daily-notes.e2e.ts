import { expect, test } from "@playwright/test"
import { OWNER_STATE, anotherMember, api, enableCalendar } from "./helpers.ts"

test.use({ storageState: OWNER_STATE })

interface CreatedDoc {
  readonly id: string
  readonly title: string
  readonly parentId: string
}

test("Ctrl/Cmd+Shift+D opens today's private daily note", async ({ page, browser }) => {
  await enableCalendar(page.request)
  await page.goto("/docs")
  await expect(page.getByRole("button", { name: "New document" }).first()).toBeVisible()
  await page.locator("body").press("ControlOrMeta+Shift+D")
  await expect(page).toHaveURL(/\/docs\/[0-9a-f-]{36}/)
  const id = /\/docs\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? ""
  const title = page.getByRole("textbox", { name: /title/i }).first()
  await expect(title).toHaveValue(/^\d{4}-\d{2}-\d{2}$/)
  await expect(page.getByText("Your tasks due this day", { exact: true })).toBeVisible()
  await expect(page.locator(".ProseMirror").first()).toContainText("Focus")

  // Another member cannot see it.
  const member = await anotherMember(page, browser)
  try {
    const response = await member.page.request.get(`/api/docs/${id}`)
    expect(response.status()).toBe(404)
    const mine = await api<CreatedDoc>(member.page.request, "POST", "/api/docs/daily", {
      date: "2026-01-02",
    })
    // Nor can the owner, a workspace admin, see the member's note without the recorded read.
    expect((await page.request.get(`/api/docs/${mine.id}`)).status()).toBe(404)
    expect((await page.request.get(`/api/docs/${mine.id}/admin-read`)).status()).toBe(200)
  } finally {
    await member.context.close()
  }
})
