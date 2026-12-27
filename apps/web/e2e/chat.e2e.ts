import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  BASE_URL,
  OWNER,
  api,
  anotherMember,
  paragraph,
  randomProjectKey,
  signIn,
  unique,
} from "./helpers.ts"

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
  const root = page.getByRole("article", { name: /^Olivia Owner, / }).filter({
    hasText: rootText,
  })
  await expect(root).toBeVisible()
  // Avatars are round here as everywhere else.
  const round = await root
    .getByRole("img", { name: "Olivia Owner", exact: true })
    .first()
    .evaluate(
      (avatar: HTMLElement) =>
        Number.parseFloat(getComputedStyle(avatar).borderTopLeftRadius) >= avatar.offsetWidth / 2,
    )
  expect(round).toBe(true)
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

test("editing a message puts focus in the editor and back on More actions after", async ({
  page,
}) => {
  const channelName = unique("edit room").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: channelName,
    kind: "public",
  })
  const text = unique("Edit me")
  await api<Message>(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(text),
  })
  await page.goto(`/c/${channel.id}`)
  // Messages are named by author and time, so a screen reader hears who wrote each one.
  const message = page.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: text })
  await message.hover()
  const more = message.getByRole("button", { name: "More actions", exact: true })
  await more.click()
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  const editor = page.getByRole("textbox", { name: "Edit message", exact: true })
  await expect(editor).toBeFocused()
  await page.keyboard.press("End")
  await page.keyboard.type(" again")
  await page.keyboard.press("Enter")
  await expect(message).toContainText(`${text} again`)
  await expect(more).toBeFocused()

  await more.click()
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  await expect(editor).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(more).toBeFocused()
})

test("files attached in the composer are all in the sent message, with the text", async ({
  page,
}) => {
  const channelName = unique("files room").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: channelName,
    kind: "public",
  })
  await page.goto(`/c/${channel.id}`)
  const composer = page.getByRole("textbox", { name: /^Message / })
  await composer.click()
  const text = unique("Two files")
  await page.keyboard.type(text)
  const first = `${unique("first").replaceAll(" ", "-")}.txt`
  const second = `${unique("second").replaceAll(" ", "-")}.txt`
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([
      { name: first, mimeType: "text/plain", buffer: Buffer.from("one") },
      { name: second, mimeType: "text/plain", buffer: Buffer.from("two") },
    ])
  await expect(composer).toContainText(first)
  await expect(composer).toContainText(second)
  // A third, alone, after the others are in.
  const third = `${unique("third").replaceAll(" ", "-")}.txt`
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles([{ name: third, mimeType: "text/plain", buffer: Buffer.from("three") }])
  await expect(composer).toContainText(third)
  await page.keyboard.press("Enter")

  const sent = page.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: text })
  await expect(sent).toContainText(first)
  await expect(sent).toContainText(second)
  await expect(sent).toContainText(third)
})

/** A 1×1 PNG, small enough to inline. */
const PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

interface FileSpec {
  readonly name: string
  readonly type: string
  /** The bytes in base64. */
  readonly data: string
}

const textFile = (label: string): FileSpec => ({
  name: `${unique(label).replaceAll(" ", "-")}.txt`,
  type: "text/plain",
  data: Buffer.from(label).toString("base64"),
})

/** Pastes files into an editor as the browser does for a copied file or screenshot. */
const pasteFiles = (target: Locator, files: ReadonlyArray<FileSpec>) =>
  target.evaluate((element, specs) => {
    const transfer = new DataTransfer()
    for (const spec of specs) {
      const bytes = Uint8Array.from(atob(spec.data), (char) => char.charCodeAt(0))
      transfer.items.add(new File([bytes], spec.name, { type: spec.type }))
    }
    element.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }),
    )
  }, files)

/** Drops files on an element as a drag from the desktop does. */
const dropFiles = async (page: Page, target: Locator, files: ReadonlyArray<FileSpec>) => {
  const dataTransfer = await page.evaluateHandle((specs) => {
    const transfer = new DataTransfer()
    for (const spec of specs) {
      const bytes = Uint8Array.from(atob(spec.data), (char) => char.charCodeAt(0))
      transfer.items.add(new File([bytes], spec.name, { type: spec.type }))
    }
    return transfer
  }, files)
  await target.dispatchEvent("dragover", { dataTransfer })
  await target.dispatchEvent("drop", { dataTransfer })
}

test("pasted images and files reach the message, alone, with text and in an edit", async ({
  page,
}) => {
  const channelName = unique("paste room").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: channelName,
    kind: "public",
  })
  await page.goto(`/c/${channel.id}`)
  const composer = page.getByRole("textbox", { name: /^Message / })
  const messages = page.getByRole("article", { name: /^Olivia Owner, / })

  // An image alone.
  const image = {
    name: `${unique("pixel").replaceAll(" ", "-")}.png`,
    type: "image/png",
    data: PIXEL_PNG,
  }
  await composer.click()
  await pasteFiles(composer, [image])
  await expect(composer.locator(`img[alt="${image.name}"]`)).toBeVisible()
  await page.keyboard.press("Enter")
  await expect(messages.locator(`img[alt="${image.name}"]`)).toBeVisible()
  await expect(composer.locator("img")).toHaveCount(0)

  // A file with text.
  const text = unique("Pasted with text")
  const file = textFile("pasted")
  await composer.click()
  await page.keyboard.type(text)
  await pasteFiles(composer, [file])
  await expect(composer).toContainText(file.name)
  await page.keyboard.press("Enter")
  const sent = messages.filter({ hasText: text })
  await expect(sent).toContainText(file.name)

  // One more, pasted while editing that message.
  const later = textFile("pasted in edit")
  await sent.hover()
  await sent.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click()
  const editor = page.getByRole("textbox", { name: "Edit message", exact: true })
  await expect(editor).toBeFocused()
  await pasteFiles(editor, [later])
  await expect(editor).toContainText(later.name)
  await page.keyboard.press("Enter")
  await expect(sent).toContainText(later.name)
  await expect(sent).toContainText(file.name)
  await expect(sent).toContainText(text)
})

test("files picked and dropped in a thread are all in the reply", async ({ page }) => {
  const channelName = unique("thread files").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: channelName,
    kind: "public",
  })
  const rootText = unique("Root for files")
  const root = await api<Message>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    {
      body: paragraph(rootText),
    },
  )
  await page.goto(`/c/${channel.id}/t/${root.id}`)
  const thread = page.getByRole("complementary", { name: "Thread", exact: true })
  const composer = thread.getByRole("textbox", { name: "Reply in thread", exact: true })
  await composer.click()
  const text = unique("Reply with files")
  await page.keyboard.type(text)
  const picked = textFile("picked")
  await thread
    .locator("input[type=file]")
    .setInputFiles([{ name: picked.name, mimeType: picked.type, buffer: Buffer.from("picked") }])
  await expect(composer).toContainText(picked.name)
  // Dropped on the composer's toolbar, not the text: it still joins the message.
  const dropped = textFile("dropped")
  await dropFiles(page, thread.getByRole("button", { name: "Attach file", exact: true }), [dropped])
  await expect(composer).toContainText(dropped.name)
  await page.keyboard.press("Enter")

  const reply = thread.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: text })
  await expect(reply).toContainText(picked.name)
  await expect(reply).toContainText(dropped.name)
})

test("a plain member attaches files picked, pasted and dropped in a channel", async ({
  page,
  browser,
}) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("member files").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const member = await anotherMember(page, browser)
  try {
    const me = await api<{ userId: string }>(member.context.request, "GET", "/api/me")
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/members`, {
      userIds: [me.userId],
    })
    await member.page.goto(`/c/${channel.id}`)
    const composer = member.page.getByRole("textbox", { name: /^Message / })
    await composer.click()
    const text = unique("Member files")
    await member.page.keyboard.type(text)
    const picked = textFile("member picked")
    await member.page
      .locator("input[type=file]")
      .first()
      .setInputFiles([{ name: picked.name, mimeType: picked.type, buffer: Buffer.from("p") }])
    await expect(composer).toContainText(picked.name)
    const pasted = textFile("member pasted")
    await pasteFiles(composer, [pasted])
    await expect(composer).toContainText(pasted.name)
    const dropped = textFile("member dropped")
    await dropFiles(member.page, composer, [dropped])
    await expect(composer).toContainText(dropped.name)
    await expect(member.page.getByText("You do not have permission to do that.")).toHaveCount(0)
    await member.page.keyboard.press("Enter")

    const sent = member.page
      .getByRole("article", { name: new RegExp(`^${member.name}, `) })
      .filter({ hasText: text })
    await expect(sent).toContainText(picked.name)
    await expect(sent).toContainText(pasted.name)
    await expect(sent).toContainText(dropped.name)
  } finally {
    await member.context.close()
  }
})

test("Threads and Saved rows have a menu with Copy link", async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  const channelName = unique("menu room").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: channelName,
    kind: "public",
  })
  const rootText = unique("Followed and saved")
  const root = await api<Message>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    {
      body: paragraph(rootText),
    },
  )
  // Replying follows the thread; saving puts the root in Saved.
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(unique("A reply")),
    threadRootId: root.id,
  })
  await api(page.request, "POST", `/api/chat/messages/${root.id}/save`)
  const link = `/c/${channel.id}/t/${root.id}`

  await page.goto("/threads")
  await page.getByRole("link").filter({ hasText: rootText }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Copy link", exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(link)

  await page.evaluate(() => navigator.clipboard.writeText(""))
  await page.goto("/saved")
  await page.getByRole("article").filter({ hasText: rootText }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Copy link", exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(link)
})

test("a new message from someone else and joining a channel are said once in the live region", async ({
  page,
  playwright,
}) => {
  // Ana joins the workspace through an invite, then creates a channel Olivia is not in.
  const email = `${unique("ana").replaceAll(" ", ".")}@e2e.test`
  const invite = await api<{ url: string }>(page.request, "POST", "/api/invites", {
    email,
    role: "member",
  })
  const token = new URL(invite.url).pathname.split("/").at(-1) ?? ""
  // A context of her own: without an empty state it would carry the owner session.
  const ana = await playwright.request.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
  })
  try {
    const name = unique("Ana Speaker")
    const password = "a fresh password 123"
    const joined = await ana.post("/api/join", {
      data: { token, name, password },
      headers: { origin: BASE_URL },
    })
    expect(joined.ok()).toBe(true)
    const signedIn = await ana.post("/api/auth/sign-in/email", {
      data: { email, password },
      headers: { origin: BASE_URL },
    })
    expect(signedIn.ok()).toBe(true)
    const anaId = (await api<{ userId: string }>(ana, "GET", "/api/me")).userId
    const ownerId = (await api<{ userId: string }>(page.request, "GET", "/api/me")).userId
    expect(anaId).not.toBe(ownerId)
    const channelName = unique("live room").toLowerCase().replaceAll(" ", "-")
    const channel = await api<Channel>(ana, "POST", "/api/chat/channels", {
      name: channelName,
      kind: "public",
    })

    // Owners may be added to new public channels: leave first, so there is something to join.
    await page.request.fetch(`/api/chat/channels/${channel.id}/leave`, {
      method: "POST",
      headers: { origin: BASE_URL },
    })
    await page.goto(`/c/${channel.id}`)
    const live = page.locator("output[aria-live=polite]")
    await page.getByRole("button", { name: "Join channel", exact: true }).click()
    await expect(live).toHaveText(`You joined #${channelName}`)

    const text = unique("Hello from Ana")
    await api(ana, "POST", `/api/chat/channels/${channel.id}/messages`, { body: paragraph(text) })
    await expect(page.getByRole("article").filter({ hasText: text })).toBeVisible()
    await expect(live).toHaveText(`${name}: ${text}`)
    // One region speaks: the channel keeps no live region of its own.
    await expect(page.locator("[aria-live]").filter({ hasText: text })).toHaveCount(1)
  } finally {
    await ana.dispose()
  }
})

test("the wheel, Page Up and Home reach the first of 1,000 messages, holding the row read as pages load", async ({
  page,
}) => {
  test.setTimeout(240_000)
  const name = unique("long history").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  const post = (text: string) =>
    api<Message>(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: paragraph(text),
    })
  await post("History first message")
  // All on one day: each older page moves the day's divider to its own top.
  for (let batch = 0; batch < 37; batch++) {
    await Promise.all(
      Array.from({ length: 27 }, (_, index) => post(`History ${batch * 27 + index + 2}`)),
    )
  }

  const timeline = page.getByRole("region", { name: `Messages in #${name}`, exact: true })
  const first = page.getByRole("article").filter({ hasText: "History first message" })
  const open = async () => {
    await page.goto(`/c/${channel.id}`)
    await expect(page.getByRole("article").first()).toBeVisible()
  }
  /** Repeats `step` until the first message is on screen; a stalled history never gets there. */
  const reachStart = async (step: () => Promise<void>) => {
    await expect(async () => {
      await step()
      await expect(first).toBeInViewport({ timeout: 250 })
    }).toPass({ timeout: 90_000, intervals: [0] })
    await expect(
      page.getByText(`This is the very beginning of #${name}.`, { exact: true }),
    ).toHaveCount(1)
  }

  await open()
  await timeline.hover()
  await reachStart(() => page.mouse.wheel(0, -4000))

  await open()
  await timeline.focus()
  await reachStart(() => page.keyboard.press("PageUp"))

  // Home, with the next older page held back until the view is measured: the message at the top
  // when the page is asked for is at the same place once it is in (its name and time may go, as
  // it joins the group above). Without motion: a smooth scroll that stalls on a busy machine
  // looks finished, and reduced motion is where a row once lagged a frame behind the scroll.
  await page.emulateMedia({ reducedMotion: "reduce" })
  const held = Promise.withResolvers<void>()
  await page.route(/\/messages\?(.*&)?before=/, async (route) => {
    await held.promise
    await route.continue()
  })
  await open()
  await timeline.focus()
  const loading = page.getByText("Loading older messages…", { exact: true })
  /** Each message drawn, by its text, with its distance from the top of the timeline. */
  const positions = () =>
    timeline.evaluate((element) => {
      const top = element.getBoundingClientRect().top
      return [...element.querySelectorAll("article")].map((article) => ({
        text: /History (\d+|first message)/.exec(article.textContent ?? "")?.[0],
        y: article.getBoundingClientRect().top - top,
      }))
    })
  await page.keyboard.press("Home")
  await expect(loading).toBeVisible()
  // Rows measured on the way keep the row read in place: measure once the view is still (the page
  // is held, so nothing else moves it).
  const scrollTop = () => timeline.evaluate((element) => element.scrollTop)
  await expect
    .poll(async () => {
      const first = await scrollTop()
      await page.waitForTimeout(300)
      return (await scrollTop()) === first
    })
    .toBe(true)
  // Home goes all the way up: the loaded history's top is in view.
  expect(await scrollTop()).toBe(0)
  // The first message starting in view. Rows above it can change once the page lands (the first
  // one joins the group above and loses its name line), so it is found by its text afterwards.
  const read = (await positions()).find((row) => row.y >= 0)
  expect(read?.text).toBeDefined()
  held.resolve()
  await expect(loading).toBeHidden()
  const after = (await positions()).find((row) => row.text === read?.text)
  expect(Math.abs((after?.y ?? Number.NaN) - (read?.y ?? 0))).toBeLessThanOrEqual(1)
  await reachStart(() => page.keyboard.press("Home"))
})

test("a thread and the details take focus when they open, and Escape gives it back", async ({
  page,
}) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("focus room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const rootText = unique("Focus root")
  await api<Message>(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(rootText),
  })
  await page.goto(`/c/${channel.id}`)
  const root = page.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: rootText })
  await expect(root).toBeVisible()
  const reply = root.getByRole("button", { name: "Reply", exact: true })
  await reply.focus()
  await page.keyboard.press("Enter")

  // The reply composer takes focus, so typing goes into the thread.
  await expect(page.getByRole("textbox", { name: "Reply in thread", exact: true })).toBeFocused()
  // Escape with a suggestion list open closes the list and keeps the thread.
  const thread = page.getByRole("complementary", { name: "Thread", exact: true })
  for (const trigger of ["/", "@o", "[[F"]) {
    await page.keyboard.type(trigger)
    await expect(thread.getByRole("listbox")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(thread.getByRole("listbox")).toHaveCount(0)
    await expect(page).toHaveURL(/\/t\//)
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.press("Backspace")
  }
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}$`))
  await expect(reply).toBeFocused()

  const members = page.getByRole("button", { name: /^\d+ members?$/ })
  await members.focus()
  await page.keyboard.press("Enter")
  const details = page.getByRole("complementary", { name: "Details" })
  await expect(details.locator(":focus")).toHaveCount(1)
  await page.keyboard.press("Escape")
  await expect(details).toHaveCount(0)
  await expect(members).toBeFocused()
})

test("a reply typed just before Escape closes the thread is still there when it opens again", async ({
  page,
}) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("draft room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const root = await api<Message>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    {
      body: paragraph(unique("Draft root")),
    },
  )
  await page.goto(`/c/${channel.id}/t/${root.id}`)
  const composer = page.getByRole("textbox", { name: "Reply in thread", exact: true })
  await expect(composer).toBeFocused()
  const draft = unique("Quick draft")
  await page.keyboard.type(draft)
  await page.keyboard.press("Escape")
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}$`))
  await page.goto(`/c/${channel.id}/t/${root.id}`)
  await expect(composer).toContainText(draft)
})

test("a followed thread whose root was deleted says so, and phones show one header on Threads", async ({
  page,
}) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("gone room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const root = await api<Message>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    {
      body: paragraph(unique("Soon gone")),
    },
  )
  const replyText = unique("Reply under a gone root")
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(replyText),
    threadRootId: root.id,
  })
  await api(page.request, "POST", `/api/chat/messages/${root.id}/delete`)

  await page.goto("/threads")
  await expect(
    page.getByRole("listitem").filter({ hasText: "This message was deleted." }).first(),
  ).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole("heading", { name: "Threads", level: 1 })).toHaveCount(1)
  await expect(page.getByRole("link", { name: /^Back to /, includeHidden: false })).toHaveCount(1)
})

test("the New channel dialog and Create task on a message create what they say", async ({
  page,
}) => {
  const key = randomProjectKey()
  const projectName = unique("Message tasks")
  await api(page.request, "POST", "/api/projects", { key, name: projectName })

  const channelName = unique("dialog room").toLowerCase().replaceAll(" ", "-")
  await page.goto("/chat")
  await page.getByRole("button", { name: "New channel", exact: true }).click()
  const channelDialog = page.getByRole("dialog", { name: "New channel", exact: true })
  await channelDialog.getByLabel("Name", { exact: true }).fill(channelName)
  await channelDialog.getByRole("button", { name: "Create channel", exact: true }).click()
  await expect(channelDialog).toBeHidden()
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}/)

  const messageText = unique("Turn me into a task")
  const composer = page.getByRole("textbox", { name: /^Message / })
  await composer.click()
  await page.keyboard.type(messageText)
  await page.keyboard.press("Enter")
  const message = page.getByRole("article").filter({ hasText: messageText }).first()
  await message.click({ button: "right" })
  await page.getByRole("menuitem", { name: "Create task", exact: true }).click()
  const taskDialog = page.getByRole("dialog", { name: "Create task from message", exact: true })
  await taskDialog.getByRole("combobox", { name: "Project" }).click()
  await page.getByRole("option", { name: new RegExp(projectName) }).click()
  // The project list is still closing: its options would match too.
  await expect(page.getByRole("option")).toHaveCount(0)
  await taskDialog.getByRole("combobox", { name: "Board" }).click()
  await page.getByRole("option").first().click()
  await taskDialog.getByRole("button", { name: "Create task", exact: true }).click()
  await expect(taskDialog).toBeHidden()
  await page.goto(`/p/${key}/board`)
  await expect(page.getByRole("button", { name: new RegExp(messageText) }).first()).toBeVisible()
})
