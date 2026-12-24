import { expect, test } from "@playwright/test"
import { api, randomProjectKey, unique } from "./helpers.ts"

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
    await page.goto("/calendar")
    await expect(page.locator("#root")).not.toBeEmpty()
    // A file or API address is never answered with the shell.
    const api = await page.goto("/api/auth/get-session").catch(() => null)
    expect(api === null || !(await api.text()).includes('id="root"')).toBe(true)
  } finally {
    await context.setOffline(false)
  }
})

test("a doc offline says its edits stay on this device, and saved again once back", async ({
  page,
  context,
}) => {
  const key = randomProjectKey()
  const project = await api<{ readonly id: string }>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Offline docs"),
  })
  const doc = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Offline doc"),
  })
  await page.goto(`/p/${key}/docs/${doc.id}`)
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
    await expect(page.getByText("This page is not available offline.")).toBeVisible()
  } finally {
    await context.setOffline(false)
  }
})

test("leaving a doc with edits made offline asks first; a quick reload online does not", async ({
  page,
  context,
}) => {
  const key = randomProjectKey()
  const project = await api<{ readonly id: string }>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Offline leave"),
  })
  const doc = await api<{ readonly id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Offline leave doc"),
  })
  const dialogs: string[] = []
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type())
    void dialog.accept()
  })
  await page.goto(`/p/${key}/docs/${doc.id}`)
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
