import { expect, test } from "@playwright/test"
import { BASE_URL, OWNER_STATE, api, anotherMember, enableCalendar, unique } from "./helpers.ts"

// Doc edits typed offline, kept while the calendar and other docs are opened meanwhile.

test("edits typed offline survive opening another doc and the calendar, and reach others once back", async ({
  page,
  context,
  browser,
}) => {
  await enableCalendar(page.request)
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    {
      name: unique("Offline keep"),
    },
  )
  const first = await api<{ readonly id: string; readonly title: string }>(
    page.request,
    "POST",
    "/api/docs",
    { parentId: project.id, title: unique("Kept doc") },
  )
  const second = await api<{ readonly id: string; readonly title: string }>(
    page.request,
    "POST",
    "/api/docs",
    { parentId: project.id, title: unique("Other doc") },
  )
  const dialogs: string[] = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type())
    void dialog.accept()
  })
  await page.goto(`/p/${project.slug}/docs/${first.id}`)
  const bar = page.getByRole("region", { name: "Status bar" })
  await expect(bar.getByRole("status")).toHaveAccessibleName(/All changes saved/)

  const typed = unique("kept while away")
  await context.setOffline(true)
  try {
    await expect(bar.getByRole("status")).toHaveAccessibleName(/kept in this tab/)
    await page.locator(".ProseMirror").first().click()
    await page.keyboard.type(typed)
    // Another doc, in the app: the first one's edits wait, and the status bar says so.
    await page
      .getByRole("tree", { name: "Documents", exact: true })
      .getByRole("link", { name: second.title, exact: true })
      .click()
    await expect(page).toHaveURL(new RegExp(`/docs/${second.id}$`))
    await expect(bar).toContainText("1 other doc waiting to sync")
    await page
      .getByRole("navigation", { name: "Project views" })
      .getByRole("link", { name: "Calendar", exact: true })
      .click()
    await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/x/calendar/calendar$`))
  } finally {
    await context.setOffline(false)
  }
  expect(dialogs).toEqual([])

  // Back online, the kept edits sync on their own: someone else reads them.
  const member = await anotherMember(page, browser)
  try {
    await expect(async () => {
      await member.page.goto(`/p/${project.slug}/docs/${first.id}`)
      await expect(member.page.locator(".ProseMirror").first()).toContainText(typed, {
        timeout: 2_000,
      })
    }).toPass({ timeout: 20_000 })
  } finally {
    await member.context.close()
  }
  // Nothing waits any more: leaving the page does not ask.
  await page.close({ runBeforeUnload: true })
  expect(dialogs).toEqual([])
})

test("offline, opening a page the browser never stored keeps the tab and its edits; it opens once back", async ({
  browser,
}) => {
  // Without the service worker no page is stored, whatever the browser had time to download.
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: OWNER_STATE,
    serviceWorkers: "block",
  })
  try {
    const page = await context.newPage()
    const project = await api<{ readonly id: string; readonly slug: string }>(
      page.request,
      "POST",
      "/api/projects",
      {
        name: unique("Never stored"),
      },
    )
    const doc = await api<{ readonly id: string; readonly title: string }>(
      page.request,
      "POST",
      "/api/docs",
      {
        parentId: project.id,
        title: unique("Held doc"),
      },
    )
    const dialogs: string[] = []
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type())
      void dialog.accept()
    })
    // The board first: the project itself is known, only the calendar's code is missing.
    await page.goto(`/p/${project.slug}/board`)
    const views = page.getByRole("navigation", { name: "Project views" })
    await expect(page.getByRole("region", { name: "To do", exact: true })).toBeVisible()
    await views.getByRole("link", { name: "Docs", exact: true }).click()
    await page
      .getByRole("tree", { name: "Documents", exact: true })
      .getByRole("link", { name: doc.title, exact: true })
      .click()
    const status = page.getByRole("region", { name: "Status bar" }).getByRole("status")
    await expect(status).toHaveAccessibleName(/All changes saved/)
    await context.setOffline(true)
    await expect(status).toHaveAccessibleName(/kept in this tab/)
    const typed = unique("held while the page fails")
    await page.locator(".ProseMirror").first().click()
    await page.keyboard.type(typed)
    await views.getByRole("link", { name: "Calendar", exact: true }).click()
    await expect(
      page.getByRole("main").getByText("This page is not available offline."),
    ).toBeVisible()
    await context.setOffline(false)
    await expect(page.locator("[data-calendar-board]")).toBeVisible({ timeout: 20_000 })
    expect(dialogs).toEqual([])
    await expect(async () => {
      const response = await page.request.get(`/api/docs/${doc.id}/export/md`)
      expect(await response.text()).toContain(typed)
    }).toPass({ timeout: 20_000 })
  } finally {
    await context.close()
  }
})
