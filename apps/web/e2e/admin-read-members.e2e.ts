import { expect, test } from "@playwright/test"
import {
  anotherMember,
  api,
  BASE_URL,
  newMember,
  OWNER,
  paragraph,
  signIn,
  unique,
} from "./helpers.ts"

test("an owner opens a member's private channel from the members list, never their DMs", async ({
  page,
  browser,
}) => {
  const name = unique("Reader target")
  const email = `${unique("reader").replaceAll(" ", ".")}@e2e.test`
  const channelName = unique("member secret").toLowerCase().replaceAll(" ", "-")

  const { url: inviteUrl } = await api<{ url: string }>(page.request, "POST", "/api/invites", {
    email,
    role: "member",
  })

  let channelId = ""
  const context = await browser.newContext()
  try {
    const member = await context.newPage()
    await member.goto(inviteUrl)
    await member.getByLabel("Your name", { exact: true }).fill(name)
    await member.getByLabel("Password", { exact: true }).fill("a fresh password 123")
    await member.getByRole("button", { name: "Create account and join", exact: true }).click()
    // Home opens the project list until the home screen is in.
    await expect(member).toHaveURL(/\/(projects)?$/)

    const owner = await api<{ userId: string }>(page.request, "GET", "/api/me")
    const channel = await api<{ id: string }>(member.request, "POST", "/api/chat/channels", {
      name: channelName,
      kind: "private",
    })
    channelId = channel.id
    await api(member.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: paragraph("only for members"),
    })
    await api(member.request, "POST", "/api/chat/dms", { userIds: [owner.userId] })
  } finally {
    await context.close()
  }

  await page.goto("/admin/members")
  await page.getByRole("button", { name: `More actions: ${name}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Open private channel", exact: true }).click()
  const picker = page.getByRole("dialog")
  // The DM with the owner is not listed: the private channel is the only entry.
  await expect(picker.getByRole("listitem")).toHaveCount(1)
  await picker.getByRole("link", { name: channelName, exact: true }).click()

  await expect(page).toHaveURL(new RegExp(`/admin/channels/${channelId}$`))
  await expect(
    page.getByText("You are reading this private channel as an administrator. Access is logged.", {
      exact: true,
    }),
  ).toBeVisible()
  await expect(page.getByText("only for members", { exact: true })).toBeVisible()
})

test("a member's access and sign-ins open from their row; a sign-in is linked by hand and removed", async ({
  page,
  browser,
}) => {
  const someone = await anotherMember(page, browser)
  await someone.context.close()
  await page.goto("/admin/members")
  await page.getByRole("button", { name: `More actions: ${someone.name}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Access and sign-in", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: `Access and sign-in of ${someone.name}` })
  await expect(dialog.getByRole("list", { name: "Permissions" })).toBeVisible()
  await expect(dialog.getByText("No component acts for them.")).toBeVisible()
  // Opening starts on the title, never on a button that changes something at once.
  await expect(
    dialog.getByRole("heading", { name: `Access and sign-in of ${someone.name}` }),
  ).toBeFocused()
  // The only sign-in cannot be removed: the row says how to shut them out instead.
  const password = dialog.getByRole("listitem").filter({ hasText: "Email and password" })
  await expect(password).toContainText("Their only sign-in. To shut them out, deactivate them.")
  await expect(password.getByRole("button", { name: /^Remove/ })).toHaveCount(0)
  // The built-in sign-in is named alone, without its internal issuer and id.
  await expect(password).not.toContainText(/ · [0-9a-f]{8}-/)

  // The form takes the focus on its first field, and an untouched one closes without asking,
  // giving the focus back to its button.
  const linkButton = dialog.getByRole("button", { name: "Link a sign-in", exact: true })
  await linkButton.focus()
  await page.keyboard.press("Enter")
  await expect(dialog.getByLabel("Provider", { exact: true })).toBeFocused()
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(linkButton).toBeFocused()

  const subject = unique("subject").replaceAll(" ", "-")
  await linkButton.click()
  await dialog.getByLabel("Provider", { exact: true }).fill("oidc")
  await dialog.getByLabel("Issuer", { exact: true }).fill("https://id.example.test")
  await dialog.getByLabel("Subject", { exact: true }).fill(subject)
  await dialog.getByRole("button", { name: "Link", exact: true }).click()
  const reauth = page.getByRole("dialog", { name: "Confirm it is you" })
  // Linking needs a fresh proof when the person holds more than a member does: answered when asked.
  const confirmIfAsked = () =>
    reauth
      .waitFor({ timeout: 3000 })
      .then(async () => {
        await reauth.getByRole("textbox", { name: "Password", exact: true }).fill(OWNER.password)
        await reauth.getByRole("button", { name: "Confirm", exact: true }).click()
      })
      .catch(() => undefined)
  await confirmIfAsked()
  const link = dialog.getByRole("listitem").filter({ hasText: subject })
  await expect(link).toContainText("By an admin")
  // The new sign-in's row holds the focus, after "Confirm it is you" too.
  await expect(link).toBeFocused()
  await link.getByRole("button", { name: "Remove oidc", exact: true }).click()
  // Removing asks first and names what is lost.
  const ask = page.getByRole("alertdialog", { name: "Remove this sign-in?" })
  await expect(ask).toContainText(`${someone.name} can no longer sign in through oidc`)
  await ask.getByRole("button", { name: "Remove sign-in", exact: true }).click()
  await confirmIfAsked()
  await expect(link).toHaveCount(0)
  // Its row is gone and the one left has nothing to press: focus goes to the section's heading.
  await expect(dialog.getByRole("heading", { name: "Sign-ins", exact: true })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(
    page.getByRole("button", { name: `More actions: ${someone.name}`, exact: true }),
  ).toBeFocused()
})

test("a sign-in removed down to the last asks first; a reset link brings the password back", async ({
  page,
  browser,
}) => {
  const person = await newMember(page, browser, "Reset target")
  await person.context.close()
  const members = await api<ReadonlyArray<{ email: string; displayName: string }>>(
    page.request,
    "GET",
    "/api/members",
  )
  const email = members.find((member) => member.displayName === person.name)?.email ?? ""
  expect(email).not.toBe("")

  await page.goto("/admin/members")
  const more = page.getByRole("button", { name: `More actions: ${person.name}`, exact: true })
  await more.click()
  await page.getByRole("menuitem", { name: "Access and sign-in", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: `Access and sign-in of ${person.name}` })
  const reauth = page.getByRole("dialog", { name: "Confirm it is you" })
  const confirmIfAsked = () =>
    reauth
      .waitFor({ timeout: 3000 })
      .then(async () => {
        await reauth.getByRole("textbox", { name: "Password", exact: true }).fill(OWNER.password)
        await reauth.getByRole("button", { name: "Confirm", exact: true }).click()
      })
      .catch(() => undefined)

  // A second sign-in, then the password one goes: asked first, and what is lost is named.
  const subject = unique("subject").replaceAll(" ", "-")
  await dialog.getByRole("button", { name: "Link a sign-in", exact: true }).click()
  await dialog.getByLabel("Provider", { exact: true }).fill("oidc")
  await dialog.getByLabel("Issuer", { exact: true }).fill("https://id.example.test")
  await dialog.getByLabel("Subject", { exact: true }).fill(subject)
  await dialog.getByRole("button", { name: "Link", exact: true }).click()
  await confirmIfAsked()
  const oidc = dialog.getByRole("listitem").filter({ hasText: subject })
  await expect(oidc).toBeVisible()
  const password = dialog.getByRole("listitem").filter({ hasText: "Email and password" })
  await password.getByRole("button", { name: "Remove Email and password", exact: true }).click()
  const ask = page.getByRole("alertdialog", { name: "Remove this sign-in?" })
  await expect(ask).toContainText(
    `${person.name} can no longer sign in with their email and password.`,
  )
  await ask.getByRole("button", { name: "Remove sign-in", exact: true }).click()
  await confirmIfAsked()
  await expect(password).toHaveCount(0)
  // The one left is the last: it has no Remove.
  await expect(oidc).toContainText("Their only sign-in. To shut them out, deactivate them.")
  await expect(oidc.getByRole("button", { name: /^Remove/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)

  // A reset link works for the account all the same: the new password signs in.
  await more.click()
  await page.getByRole("menuitem", { name: "Create password reset link", exact: true }).click()
  await confirmIfAsked()
  const share = page.getByRole("dialog", { name: "Share this link" })
  const url = await share.getByRole("textbox", { name: "Link", exact: true }).inputValue()
  await share.getByRole("button", { name: "Done", exact: true }).click()
  const context = await browser.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const guest = await context.newPage()
    await guest.goto(url)
    await guest.getByLabel("New password", { exact: true }).fill("a brand new password 456")
    await guest.getByRole("button", { name: "Change password", exact: true }).click()
    await expect(guest.getByRole("heading", { name: "Password changed" })).toBeVisible()
    await signIn(guest, email, "a brand new password 456")
  } finally {
    await context.close()
  }
})
