import { expect, test } from "@playwright/test"
import { api, unique } from "./helpers.ts"

test("a new member joins through an invite link and lands in the app", async ({
  page,
  browser,
}) => {
  const email = `${unique("invitee").replaceAll(" ", ".")}@e2e.test`
  const password = "a fresh password 123"

  // The invite comes from the API: the admin console that makes them is not rebuilt yet.
  const invite = await api<{ url: string }>(page.request, "POST", "/api/invites", {
    email,
    role: "member",
  })
  expect(invite.url).toContain("/join/")

  const context = await browser.newContext()
  const guest = await context.newPage()
  await guest.goto(invite.url)
  await expect(guest.getByLabel("Email", { exact: true })).toHaveValue(email)
  await guest.getByLabel("Your name", { exact: true }).fill("New Member")
  await guest.getByLabel("Password", { exact: true }).fill(password)
  await guest.getByRole("button", { name: "Create account and join", exact: true }).click()

  await expect(guest).toHaveURL(/^https?:\/\/[^/]+\/$/)
  await expect(guest.locator("main").first()).toBeVisible()

  // The link is single use.
  await guest.goto(invite.url)
  await expect(guest.getByRole("heading", { name: "Invite unavailable" })).toBeVisible()
  await context.close()
})
