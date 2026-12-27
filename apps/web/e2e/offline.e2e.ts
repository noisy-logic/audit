import { expect, test } from "@playwright/test"
import { BASE_URL, OWNER_STATE, api, anotherMember, enableCalendar, unique } from "./helpers.ts"

test("an app route opens offline from the service worker's shell, a server path does not", async ({
  page,
  context,
}) => {
  await page.goto("/")
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  // Controlled from the next load on.
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true)
  await context.setOffline(true)
  try {
    await page.goto("/inbox")
    await expect(page.getByRole("main")).toBeVisible()
    // A file or API address is never answered with the shell.
    const api = await page.goto("/api/auth/get-session").catch(() => null)
    expect(api === null || !/<!doctype html>/i.test(await api.text())).toBe(true)
  } finally {
    await context.setOffline(false)
  }
})

test("a doc offline says its edits stay in this tab, and saved again once back", async ({
  page,
  context,
}) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    {
      name: unique("Offline docs"),
    },
  )
  const doc = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Offline doc"),
  })
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const status = page.getByRole("region", { name: "Status bar" }).getByRole("status")
  await expect(status).toHaveAccessibleName(/All changes saved/)
  const editor = page.locator(".ProseMirror").first()

  await context.setOffline(true)
  const typed = unique("written offline")
  try {
    await expect(status).toHaveAccessibleName(/kept in this tab/)
    await editor.click()
    await page.keyboard.type(typed)
    await expect(status).toHaveAccessibleName(/kept in this tab/)
    await expect(status).not.toHaveAccessibleName(/All changes saved/)
  } finally {
    await context.setOffline(false)
  }
  await expect(status).toHaveAccessibleName(/All changes saved/, { timeout: 20_000 })
  await page.reload()
  await expect(page.locator(".ProseMirror").first()).toContainText(typed)
})

test("a heavy page never opened says it is not available offline instead of breaking", async ({
  page,
  context,
}) => {
  await page.goto("/")
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true)
  await context.setOffline(true)
  try {
    // The docs page (with the editor) is cached when it first opens, not precached.
    await page.goto("/docs")
    await expect(
      page.getByRole("main").getByText("This page is not available offline."),
    ).toBeVisible()
  } finally {
    await context.setOffline(false)
  }
})

test("leaving a doc with edits made offline asks first; a quick reload online does not", async ({
  page,
  context,
}) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    {
      name: unique("Offline leave"),
    },
  )
  const doc = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Offline leave doc"),
  })
  const dialogs: string[] = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type())
    void dialog.accept()
  })
  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const status = page.getByRole("region", { name: "Status bar" }).getByRole("status")
  const editor = page.locator(".ProseMirror").first()
  await expect(status).toHaveAccessibleName(/All changes saved/)

  // Online, an edit on its way to the server does not hold the reload back.
  await editor.click()
  await page.keyboard.type(unique("typed online"))
  await page.reload()
  await expect(status).toHaveAccessibleName(/All changes saved/)
  expect(dialogs).toEqual([])

  await context.setOffline(true)
  await expect(status).toHaveAccessibleName(/kept in this tab/)
  await editor.click()
  await page.keyboard.type(unique("typed offline"))
  // Nothing of the doc is written to the device.
  expect(
    await page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name)),
  ).not.toContainEqual(expect.stringMatching(/doc/i))
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => dialogs).toEqual(["beforeunload"])
})

/** Waits until the service worker controls the page, so an offline load gets the app shell. */
const controlled = async (page: import("@playwright/test").Page) => {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true)
}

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
    await expect(page).toHaveURL(new RegExp(`/x/calendar/\\?project=${project.slug}$`))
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

test("an edit typed just before leaving a doc online still reaches the server", async ({
  page,
}) => {
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    {
      name: unique("Last words"),
    },
  )
  const first = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Left doc"),
  })
  const second = await api<{ readonly id: string; readonly title: string }>(
    page.request,
    "POST",
    "/api/docs",
    { parentId: project.id, title: unique("Next doc") },
  )
  await page.goto(`/p/${project.slug}/docs/${first.id}`)
  await expect(
    page.getByRole("region", { name: "Status bar" }).getByRole("status"),
  ).toHaveAccessibleName(/All changes saved/)
  const typed = unique("last words")
  await page.locator(".ProseMirror").first().click()
  await page.keyboard.type(typed)
  // Straight away, before the server confirmed it.
  await page
    .getByRole("tree", { name: "Documents", exact: true })
    .getByRole("link", { name: second.title, exact: true })
    .click()
  await expect(page).toHaveURL(new RegExp(`/docs/${second.id}$`))
  await expect
    .poll(async () => (await page.request.get(`/api/docs/${first.id}/export/md`)).text(), {
      timeout: 20_000,
    })
    .toContain(typed)
})

test("an offline reload shows the app at once", async ({ page, context }) => {
  await page.goto("/inbox")
  await controlled(page)
  await context.setOffline(true)
  try {
    const started = Date.now()
    await page.reload()
    await expect(page.getByRole("navigation", { name: "Workspace", exact: true })).toBeVisible({
      timeout: 3_000,
    })
    expect(Date.now() - started).toBeLessThan(3_000)
  } finally {
    await context.setOffline(false)
  }
})

test("signing out offline says what happened and ends the session once the server answers", async ({
  page,
  browser,
}) => {
  const member = await anotherMember(page, browser)
  try {
    const shared = member.page
    await shared.goto("/")
    await controlled(shared)
    await member.context.setOffline(true)
    await shared.getByRole("button", { name: new RegExp(member.name) }).click()
    await shared.getByRole("menuitem", { name: "Sign out", exact: true }).click()
    await expect(shared).toHaveURL(/\/login$/)
    const notice = shared.getByRole("status").filter({ hasText: "You signed out while offline." })
    await expect(notice).toBeVisible()
    // Until the server ends the session, this browser opens the sign-in page, not their app.
    await shared.goto("/")
    await expect(shared).toHaveURL(/\/login$/)

    await member.context.setOffline(false)
    await expect(notice).toBeHidden({ timeout: 15_000 })
    const me = await member.context.request.get("/api/me")
    expect(me.status()).toBe(401)
  } finally {
    await member.context.close()
  }
})
