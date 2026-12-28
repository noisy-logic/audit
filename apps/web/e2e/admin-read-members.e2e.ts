import { expect, test } from "@playwright/test"
import { anotherMember, api, OWNER, paragraph, unique } from "./helpers.ts"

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

  const subject = unique("subject").replaceAll(" ", "-")
  await dialog.getByRole("button", { name: "Link a sign-in", exact: true }).click()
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
