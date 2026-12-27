import { expect, test } from "@playwright/test"
import { anotherMember } from "./helpers.ts"

// The sign-out part of `offline.e2e.ts`.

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
    await expect(notice).toBeVisible()

    // The notice stays until the server ended the session, then leaves once: it never blinks
    // away while the page reloads what it shows.
    await shared.evaluate(() => {
      const changes: string[] = []
      Object.assign(window, { __noticeChanges: changes })
      let shown = true
      new MutationObserver(() => {
        const now = document.body.textContent?.includes("You signed out while offline.") ?? false
        if (now !== shown) changes.push(now ? "back" : "gone")
        shown = now
      }).observe(document.body, { childList: true, subtree: true, characterData: true })
    })
    await member.context.setOffline(false)
    await expect(notice).toBeHidden({ timeout: 15_000 })
    expect(await shared.evaluate(() => Reflect.get(window, "__noticeChanges"))).toEqual(["gone"])
    const me = await member.context.request.get("/api/me")
    expect(me.status()).toBe(401)
  } finally {
    await member.context.close()
  }
})
