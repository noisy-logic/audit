import { expect, test } from "@playwright/test"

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
