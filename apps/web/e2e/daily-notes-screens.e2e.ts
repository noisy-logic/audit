import { expect, test } from "@playwright/test"
import { OWNER_STATE, api, enableCalendar, newMember } from "./helpers.ts"

// The daily note's parts that need the calendar component's page and the members page; the
// shortcut itself is in `daily-notes.e2e.ts`.
test.use({ storageState: OWNER_STATE })

interface CreatedDoc {
  readonly id: string
  readonly title: string
  readonly parentId: string
}

test("the calendar's daily note button opens today's note", async ({ page }) => {
  await enableCalendar(page.request)
  await page.goto("/docs")
  await expect(page.getByRole("button", { name: "New document" }).first()).toBeVisible()
  await page.locator("body").press("ControlOrMeta+Shift+D")
  await expect(page).toHaveURL(/\/docs\/[0-9a-f-]{36}/)
  const id = /\/docs\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? ""

  // The same day opens the same note.
  await page.goto("/x/calendar/")
  await page.getByRole("button", { name: /^Daily note for / }).click()
  await expect(page).toHaveURL(new RegExp(`/docs/${id}`))
})

test("an owner opens a member's personal note read-only from the members page", async ({
  page,
  browser,
}) => {
  const member = await newMember(page, browser, "Dana Daily")
  const note = await api<CreatedDoc>(member.page.request, "POST", "/api/docs/daily", {
    date: "2026-02-03",
  }).finally(() => member.context.close())

  await page.goto("/admin/members")
  await page.getByRole("button", { name: `More actions: ${member.name}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Open personal notes", exact: true }).click()
  const picker = page.getByRole("dialog")
  await expect(picker.getByRole("listitem")).toHaveCount(1)
  await picker.getByRole("link", { name: "2026-02-03", exact: true }).click()

  await expect(page).toHaveURL(new RegExp(`/admin/docs/${note.id}$`))
  await expect(
    page.getByText("You are reading this personal note as an administrator. Access is logged.", {
      exact: true,
    }),
  ).toBeVisible()
  // The note is shown by the read-only renderer: its content, and nothing editable.
  const main = page.getByRole("main")
  await expect(main.locator(".rich-text").getByRole("heading", { name: "Focus" })).toBeVisible()
  await expect(main.locator("[contenteditable='true']")).toHaveCount(0)
})
