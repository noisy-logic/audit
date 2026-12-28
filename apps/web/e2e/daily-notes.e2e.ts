import { expect, test } from "@playwright/test"
import { OWNER_STATE, anotherMember, api, enableCalendar, unique } from "./helpers.ts"
import { createProject, createTask, userIdOf } from "./home-shared.ts"

test.use({ storageState: OWNER_STATE })

interface CreatedDoc {
  readonly id: string
  readonly title: string
  readonly parentId: string
}

test("Ctrl/Cmd+Shift+D opens today's private daily note", async ({ page, browser }) => {
  await enableCalendar(page.request)
  await page.goto("/docs")
  await expect(page.getByRole("button", { name: "New doc" }).first()).toBeVisible()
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

test("a daily note lists the reader's own tasks due that day, not everyone's", async ({ page }) => {
  // A day of its own, within the year the tasks view answers for.
  const day = new Date(Date.now() + (100 + Math.floor(Math.random() * 200)) * 86_400_000)
    .toISOString()
    .slice(0, 10)
  const project = await createProject(page.request, "Daily tasks")
  const mine = unique("Mine due")
  const nobodys = unique("Nobody's due")
  await createTask(page.request, project, mine, {
    assignees: [await userIdOf(page.request)],
    dueAt: `${day}T00:00:00.000Z`,
  })
  await createTask(page.request, project, nobodys, { dueAt: `${day}T00:00:00.000Z` })
  const note = await api<CreatedDoc>(page.request, "POST", "/api/docs/daily", { date: day })
  await page.goto(`/docs/${note.id}`)
  const panel = page.getByRole("region", { name: "This day" })
  await expect(panel.getByRole("link", { name: new RegExp(mine) })).toBeVisible()
  await expect(panel.getByText(nobodys)).toHaveCount(0)
})

test("a project's manager turns its shared daily note on, and its docs then offer it", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Daily project"),
  })
  await page.goto(`/p/${project.slug}/docs`)
  await page.getByRole("button", { name: "More doc actions" }).click()
  await expect(page.getByRole("menuitem", { name: "Today's daily note" })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: "Today's project note" })).toHaveCount(0)
  await page.keyboard.press("Escape")

  await page.goto(`/p/${project.slug}/settings`)
  const daily = page.getByRole("switch", { name: "Keep a shared project daily note" })
  await expect(daily).not.toBeChecked()
  await daily.press("Space")
  await expect(daily).toBeChecked()
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible()

  await page.goto(`/p/${project.slug}/docs`)
  await page.getByRole("button", { name: "More doc actions" }).click()
  await page.getByRole("menuitem", { name: "Today's project note" }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/docs/[0-9a-f-]{36}`))
  const opened = /\/docs\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? ""
  const note = await api<{ dailyDate: string | null; projectId: string | null }>(
    page.request,
    "GET",
    `/api/docs/${opened}`,
  )
  expect(note.dailyDate).not.toBeNull()
  expect(note.projectId).toBe(project.id)
})
