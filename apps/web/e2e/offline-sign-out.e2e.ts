import { expect, test } from "@playwright/test"
import { anotherMember } from "./helpers.ts"

// The sign-out part of `offline.e2e.ts`. The notice works; it waits for the server to end the
// session: once back online the page's sign-out answers 200, yet `/api/me` still answers 200.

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
    await expect(shared).toHaveURL(/\/sign-in$/)
    const notice = shared.getByRole("status").filter({ hasText: "You signed out while offline." })
    await expect(notice).toBeVisible()
    // Until the server ends the session, this browser opens the sign-in page, not their app.
    await shared.goto("/")
    await expect(shared).toHaveURL(/\/sign-in$/)

    await member.context.setOffline(false)
    await expect(notice).toBeHidden({ timeout: 15_000 })
    const me = await member.context.request.get("/api/me")
    expect(me.status()).toBe(401)
  } finally {
    await member.context.close()
  }
})
