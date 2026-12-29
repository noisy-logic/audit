import { expect, test } from "@playwright/test"
import { api, paragraph, unique } from "./helpers.ts"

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
