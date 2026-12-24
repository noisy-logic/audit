import { expect, test } from "@playwright/test"
import { OWNER, api, paragraph, signIn, unique } from "./helpers.ts"

interface Channel {
  readonly id: string
}
interface Message {
  readonly id: string
}

test("a reply in a message thread shows up in the thread", async ({ page }) => {
  const channelName = unique("thread room").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: channelName,
    kind: "public",
  })
  const rootText = unique("Root message")
  await api<Message>(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(rootText),
  })

  await page.goto(`/c/${channel.id}`)
  const root = page.getByRole("article", { name: "Message", exact: true }).filter({
    hasText: rootText,
  })
  await expect(root).toBeVisible()
  await root.hover()
  await root.getByRole("button", { name: "Reply", exact: true }).click()

  const composer = page.getByRole("textbox", { name: "Reply in thread", exact: true })
  await expect(composer).toBeVisible()
  const replyText = unique("Thread reply")
  await composer.click()
  await page.keyboard.type(replyText)
  await page.keyboard.press("Enter")

  await expect(page.getByRole("complementary", { name: "Thread", exact: true })).toContainText(
    replyText,
  )
})

test("an unsent draft never reaches the next person to sign in on the same browser", async ({
  page,
  browser,
}) => {
  // Ana, a new member, signs in on a browser of her own: the one Olivia uses next.
  const email = `${unique("ana").replaceAll(" ", ".")}@e2e.test`
  await page.goto("/admin/invites")
  await page.getByLabel("Email", { exact: true }).fill(email)
  await page.getByRole("button", { name: "Create invite", exact: true }).click()
  const inviteUrl = await page.getByLabel("Invite link", { exact: true }).inputValue()
  const owner = await api<{ userId: string }>(page.request, "GET", "/api/me")

  const context = await browser.newContext()
  try {
    const shared = await context.newPage()
    await shared.goto(inviteUrl)
    const name = unique("Ana Draft")
    await shared.getByLabel("Your name", { exact: true }).fill(name)
    await shared.getByLabel("Password", { exact: true }).fill("a fresh password 123")
    await shared.getByRole("button", { name: "Create account and join", exact: true }).click()
    await expect(shared).toHaveURL(/\/$/)
    const dm = await api<Channel>(shared.request, "POST", "/api/chat/dms", {
      userIds: [owner.userId],
    })

    await shared.goto(`/c/${dm.id}`)
    const draft = unique("Ana's unsent plan")
    const composer = shared.getByRole("textbox", { name: /^Message / })
    await composer.click()
    await shared.keyboard.type(draft)
    await expect
      .poll(() => shared.evaluate(() => JSON.stringify({ ...window.localStorage })))
      .toContain(draft)

    // Signing out says what is lost before it goes.
    await shared.getByRole("button", { name: new RegExp(name) }).click()
    await shared.getByRole("menuitem", { name: "Sign out", exact: true }).click()
    const confirm = shared.getByRole("alertdialog")
    await expect(confirm).toContainText("You have unsent chat messages.")
    await confirm.getByRole("button", { name: "Sign out and discard", exact: true }).click()
    await expect(shared).toHaveURL(/\/login$/)
    expect(await shared.evaluate(() => JSON.stringify({ ...window.localStorage }))).not.toContain(
      draft,
    )

    await signIn(shared, OWNER.email, OWNER.password)
    await shared.goto(`/c/${dm.id}`)
    const ownComposer = shared.getByRole("textbox", { name: /^Message / })
    await expect(ownComposer).toBeVisible()
    await expect(ownComposer).not.toContainText(draft)
    await expect(shared.getByText(draft)).toHaveCount(0)
  } finally {
    await context.close()
  }
})
