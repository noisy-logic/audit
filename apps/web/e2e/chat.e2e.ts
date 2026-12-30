import { expect, test, type Locator, type Page } from "@playwright/test"
import { BASE_URL, OWNER, api, anotherMember, paragraph, signIn, unique } from "./helpers.ts"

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
  // Ana, a new member, signs in on a browser of her own: the one Olivia uses next. The invite is
  // made through the API: the invites screen is not part of chat.
  const email = `${unique("ana").replaceAll(" ", ".")}@e2e.test`
  const { url: inviteUrl } = await api<{ url: string }>(page.request, "POST", "/api/invites", {
    email,
    role: "member",
  })
  const owner = await api<{ userId: string }>(page.request, "GET", "/api/me")

  const context = await browser.newContext()
  try {
    const shared = await context.newPage()
    await shared.goto(inviteUrl)
    const name = unique("Ana Draft")
    await shared.getByLabel("Your name", { exact: true }).fill(name)
    await shared.getByLabel("Password", { exact: true }).fill("a fresh password 123")
    await shared.getByRole("button", { name: "Create account and join", exact: true }).click()
    // Home opens the project list until the home screen is in.
    await expect(shared).toHaveURL(/\/(projects)?$/)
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
    await expect(shared).toHaveURL(/\/sign-in$/)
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
    // The app's one polite live region.
    const live = page.locator("[data-announcer]")
    await page.getByRole("button", { name: "Join channel", exact: true }).click()
    await expect(live).toHaveText(`You joined #${channelName}`)

    const text = unique("Hello from Ana")
    await api(ana, "POST", `/api/chat/channels/${channel.id}/messages`, { body: paragraph(text) })
    await expect(page.getByRole("article").filter({ hasText: text })).toBeVisible()
    await expect(live).toHaveText(`${name}: ${text}`)
    // One region speaks: the channel keeps no live region of its own.
    await expect(page.locator("[aria-live]").filter({ hasText: text })).toHaveCount(1)

    // While the person types, a new message waits and is said once typing pauses.
    await page.getByRole("textbox", { name: /^Message / }).click()
    await page.keyboard.type("Writing a reply")
    const later = unique("Said after the pause")
    await api(ana, "POST", `/api/chat/channels/${channel.id}/messages`, { body: paragraph(later) })
    await expect(page.getByRole("article").filter({ hasText: later })).toBeVisible()
    await expect(live).not.toHaveText(`${name}: ${later}`)
    await expect(live).toHaveText(`${name}: ${later}`)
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

test("messages never overlap: wrapped, right to left, pictures and code, at 1440 and 375 px, up and down", async ({
  page,
}) => {
  test.setTimeout(240_000)
  const name = unique("tall rows").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/c/${channel.id}`)
  // A 640 × 360 picture drawn by the browser: it has no size until it loads, as in real use.
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 640
    canvas.height = 360
    const context = canvas.getContext("2d")
    if (context === null) throw new Error("no 2D canvas")
    context.fillStyle = "#6366f1"
    context.fillRect(0, 0, 640, 360)
    return canvas.toDataURL("image/png").split(",")[1] ?? ""
  })
  const uploaded = await page.request.post(`/api/files?parentId=${channel.id}`, {
    headers: { origin: BASE_URL },
    multipart: {
      file: { name: "wide.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") },
    },
  })
  expect(uploaded.ok()).toBe(true)
  const file: { readonly id: string } = await uploaded.json()
  const picture = file.id
  const bodies = (index: number) => {
    switch (index % 6) {
      case 0:
        return paragraph(`Row ${index}: ${"a sentence long enough to wrap over lines ".repeat(9)}`)
      case 1:
        return paragraph(`Row ${index}: ${"שלום עולם, זו הודעה ארוכה מימין לשמאל ".repeat(7)}`)
      case 2:
        return {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: `Row ${index}: a picture` }] },
            { type: "image", attrs: { src: `/files/${picture}`, alt: `Picture ${index}` } },
          ],
        }
      case 3:
        return {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: `Row ${index}: code` }] },
            {
              type: "codeBlock",
              attrs: { language: null },
              content: [
                {
                  type: "text",
                  text: "const total = rows.reduce((sum, row) => sum + row.size, 0)\n".repeat(6),
                },
              ],
            },
          ],
        }
      case 4:
        return paragraph(`Row ${index}: https://example.com/${"unbroken".repeat(40)}`)
      default:
        return paragraph(
          `Row ${index}: مرحبا بالعالم، هذه رسالة طويلة من اليمين إلى اليسار `.repeat(5),
        )
    }
  }
  for (let index = 1; index <= 150; index++) {
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: bodies(index),
    })
  }

  // Pictures wait until let through: they load while the list is read, as on a slow line.
  let release = Promise.withResolvers<void>()
  await page.route(/\/files\/[0-9a-f-]+$/, async (route) => {
    await release.promise
    await route.continue()
  })
  const timeline = page.getByRole("region", { name: `Messages in #${name}`, exact: true })
  /** Every drawn row that starts above the end of the row before it, by more than a pixel. */
  const overlaps = () =>
    timeline.evaluate((element) => {
      const rows = [...(element.firstElementChild?.children ?? [])]
        .map((row) => ({
          text: /Row \d+/.exec(row.textContent ?? "")?.[0] ?? row.textContent?.slice(0, 24),
          box: row.getBoundingClientRect(),
        }))
        .toSorted((a, b) => a.box.top - b.box.top)
      return rows.flatMap((row, index) => {
        const above = rows[index - 1]
        return above !== undefined && row.box.top < above.box.bottom - 1
          ? [
              `${row.text} starts ${Math.round(above.box.bottom - row.box.top)} px into ${above.text}`,
            ]
          : []
      })
    })
  const noOverlap = () => expect.poll(overlaps, { timeout: 2000 }).toEqual([])
  const first = page.getByRole("article").filter({ hasText: "Row 1:" })
  const last = page.getByRole("article").filter({ hasText: "Row 150:" })
  const readBothWays = async () => {
    await timeline.hover()
    for (let step = 0; step < 80 && !(await inView(first)); step++) {
      await page.mouse.wheel(0, -700)
      await noOverlap()
    }
    await expect(first).toBeInViewport()
    for (let step = 0; step < 80 && !(await inView(last)); step++) {
      await page.mouse.wheel(0, 700)
      await noOverlap()
    }
    await expect(last).toBeInViewport()
  }

  await page.goto(`/c/${channel.id}`)
  await expect(last).toBeInViewport()
  await noOverlap()
  // A picture that loads above the view does not move the message read under it.
  const picture146 = page.getByRole("article").filter({ hasText: "Row 146: a picture" })
  const read = page.getByRole("article").filter({ hasText: "Row 147: code" })
  await picture146.evaluate((article) => {
    const scroller = article.closest("section")
    if (scroller === null) return
    scroller.scrollTop +=
      article.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + 4
  })
  await expect(read).toBeInViewport()
  const before = (await read.boundingBox())?.y
  release.resolve()
  await expect
    .poll(() =>
      picture146.locator("img").evaluate((image: HTMLImageElement) => image.naturalHeight),
    )
    .toBeGreaterThan(0)
  await expect.poll(async () => (await picture146.boundingBox())?.height).toBeGreaterThan(200)
  await page.waitForTimeout(200)
  expect(
    Math.abs(((await read.boundingBox())?.y ?? Number.NaN) - (before ?? 0)),
  ).toBeLessThanOrEqual(1)
  await noOverlap()
  await readBothWays()

  // On a phone, the same rows wrap again, and pictures load late again.
  release = Promise.withResolvers<void>()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`/c/${channel.id}`)
  await expect(last).toBeInViewport()
  await noOverlap()
  setTimeout(() => release.resolve(), 1500)
  await readBothWays()
})

test("offline, the notice says messages wait and stays clear of the composer, on phones too", async ({
  page,
  context,
}) => {
  const name = unique("offline room").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  const composer = page.getByRole("textbox", { name: /^Message / })
  const notice = page.getByRole("status").filter({
    hasText: "You are offline. Messages wait here and are sent when the connection is back.",
  })
  for (const [width, height] of [
    [1440, 900],
    [375, 812],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto(`/c/${channel.id}`)
    await expect(composer).toBeVisible()
    await context.setOffline(true)
    await expect(notice).toBeVisible()
    const pill = await notice.locator("p").boundingBox()
    const box = await composer.boundingBox()
    expect((pill?.y ?? 0) + (pill?.height ?? 0)).toBeLessThanOrEqual(box?.y ?? 0)
    // What it says holds: a message written now waits, and goes once the connection is back.
    const text = unique(`Written offline at ${width}`)
    await composer.click()
    await page.keyboard.type(text)
    await page.keyboard.press("Enter")
    const waiting = page.getByRole("article", { name: /not sent yet$/ }).filter({ hasText: text })
    await expect(waiting).toContainText("Waiting for the connection; it sends by itself.")
    await context.setOffline(false)
    await expect(waiting).toHaveCount(0)
    await expect(
      page.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: text }),
    ).toBeVisible()
  }
})

test("the message field is there from the first frame, holds still, and keeps keys typed before the editor", async ({
  page,
}) => {
  const name = unique("early keys").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  // The editor's chunk waits until let through, as on a slow line.
  let release = Promise.withResolvers<void>()
  await page.route(/\/assets\/editors-[\w-]+\.js$/, async (route) => {
    await release.promise
    await route.continue()
  })
  await page.goto(`/c/${channel.id}`)
  const field = page.getByRole("textbox", { name: `Message #${name}`, exact: true })
  await expect(field).toBeVisible()
  await expect(field).toHaveAttribute("placeholder", `Message #${name}`)
  const frame = field.locator("xpath=ancestor::div[contains(@class, 'rounded-xl')][1]")
  const send = page.getByRole("button", { name: "Send", exact: true })
  const before = { frame: await frame.boundingBox(), send: await send.boundingBox() }

  // A message written and sent before the editor is there goes once it is.
  await field.click()
  await page.keyboard.type("Sent before the editor")
  await page.keyboard.press("Enter")
  release.resolve()
  const article = (text: string) =>
    page.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: text })
  await expect(article("Sent before the editor")).toBeVisible()
  await expect(page.locator(".ProseMirror[contenteditable='true']")).toBeVisible()
  // The editor took the field's place: the same size and buttons, its text the same.
  await expect(field).toBeEmpty()
  await expect(field).toBeFocused()
  expect(await frame.boundingBox()).toEqual(before.frame)
  expect(await send.boundingBox()).toEqual(before.send)

  // Keys typed while the editor arrives all land, in order.
  release = Promise.withResolvers<void>()
  await page.goto(`/c/${channel.id}`)
  await field.click()
  await page.keyboard.type("Half typed ")
  release.resolve()
  await page.keyboard.type("and finished")
  await page.keyboard.press("Enter")
  await expect(article("Half typed and finished")).toBeVisible()
})

test("on a phone the conversation's actions are one button in the top bar, with no second row", async ({
  browser,
  page,
}) => {
  const name = unique("phone header").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  // A phone: a coarse pointer, whose targets are 44 px.
  const context = await browser.newContext({
    storageState: "e2e/.auth/owner.json",
    baseURL: BASE_URL,
    viewport: { width: 375, height: 812 },
    hasTouch: true,
  })
  const phone = await context.newPage()
  await phone.goto(`/c/${channel.id}`)
  const timeline = phone.getByRole("region", { name: `Messages in #${name}`, exact: true })
  const actions = phone.getByRole("button", { name: "Conversation actions", exact: true })
  await expect(actions).toHaveCount(1)
  // Members and Pinned are in its menu, so the title keeps the bar's room.
  await expect(phone.getByRole("button", { name: "1 member", exact: true })).toHaveCount(0)
  const bar = await actions.boundingBox()
  const list = await timeline.boundingBox()
  // The button shares the top bar's row; the messages start right under it.
  expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(list?.y ?? 0)
  expect((list?.y ?? 0) - ((bar?.y ?? 0) + (bar?.height ?? 0))).toBeLessThan(16)
  expect(bar?.height ?? 0).toBeGreaterThanOrEqual(44)
  // Members opens the details on their tab.
  await actions.tap()
  await phone.getByRole("menuitem", { name: "1 member" }).tap()
  await expect(phone.getByRole("tab", { name: /Members/ })).toHaveAttribute("aria-selected", "true")
  await context.close()
})

test("a thread's Follow says whether it is followed and what a press does", async ({ page }) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("follow room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const root = await api<Message>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    {
      body: paragraph(unique("Follow root")),
    },
  )
  await page.goto(`/c/${channel.id}/t/${root.id}`)
  const thread = page.getByRole("complementary", { name: "Thread" })
  const following = thread.getByRole("button", { name: "Following. Stop following this thread" })
  const notFollowing = thread.getByRole("button", { name: "Follow. Be told of new replies" })
  // Reading a thread follows it.
  await expect(following).toHaveText("Following")
  await following.hover()
  await expect(page.getByRole("tooltip")).toHaveText("Stop following this thread")
  await following.click()
  await expect(notFollowing).toHaveText("Follow")
  await notFollowing.click()
  await expect(following).toHaveText("Following")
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
    // The suggestion list floats over the page, outside the panel.
    await expect(page.getByRole("listbox")).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("listbox")).toHaveCount(0)
    await expect(page).toHaveURL(/\/t\//)
    await expect(thread).toBeVisible()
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
  const projectName = unique("Message tasks")
  const project = await api<{ readonly slug: string }>(page.request, "POST", "/api/projects", {
    name: projectName,
  })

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
  // The message as the server has it: while it is being sent it has no actions yet.
  const message = page
    .getByRole("article", { name: /^Olivia Owner, (?!not sent)/ })
    .filter({ hasText: messageText })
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
  await page.goto(`/p/${project.slug}/board`)
  await expect(page.getByRole("button", { name: new RegExp(messageText) }).first()).toBeVisible()
})

test("a new channel takes the focus to its own message field, never the last channel's", async ({
  page,
}) => {
  const old = await api<{ readonly id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("old room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  await page.goto(`/c/${old.id}`)
  const field = page.getByRole("textbox", { name: /^Message / })
  await expect(field).toBeVisible()
  // The new channel is slow to come: until then the page still shows the old one.
  await page.route(/\/api\/chat\/channels\/[0-9a-f-]{36}/, async (route) => {
    if (!route.request().url().includes(old.id))
      await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
  const name = unique("new room").toLowerCase().replaceAll(" ", "-")
  await page.getByRole("button", { name: "New channel", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "New channel", exact: true })
  await dialog.getByLabel("Name", { exact: true }).fill(name)
  await dialog.getByRole("button", { name: "Create channel", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(field).not.toBeFocused()
  await expect(page.getByRole("textbox", { name: `Message #${name}`, exact: true })).toBeFocused()
})

test("Create task in a project's channel starts from its project and first board, and gives focus back", async ({
  page,
}) => {
  const projectName = unique("Channel tasks")
  const project = await api<{ readonly id: string; readonly slug: string }>(
    page.request,
    "POST",
    "/api/projects",
    { name: projectName },
  )
  const channels = await api<ReadonlyArray<{ id: string; projectId: string | null }>>(
    page.request,
    "GET",
    "/api/chat/channels",
  )
  const channel = channels.find((candidate) => candidate.projectId === project.id)
  expect(channel).toBeDefined()
  const messageText = unique("Task from the project channel")
  await api(page.request, "POST", `/api/chat/channels/${channel!.id}/messages`, {
    body: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: messageText }] }],
    },
  })
  await page.goto(`/c/${channel!.id}`)
  const message = page.getByRole("article").filter({ hasText: messageText })
  await message.hover()
  await message.getByRole("button", { name: "More actions", exact: true }).click()
  await page.getByRole("menuitem", { name: "Create task", exact: true }).click()
  const taskDialog = page.getByRole("dialog", { name: "Create task from message", exact: true })
  await expect(taskDialog.getByRole("combobox", { name: "Project" })).toHaveValue(projectName)
  const create = taskDialog.getByRole("button", { name: "Create task", exact: true })
  await expect(create).toBeEnabled()
  // By keyboard: the project's list may be open over the button.
  await create.press("Enter")
  await expect(taskDialog).toBeHidden()
  await expect(message.getByRole("button", { name: "More actions", exact: true })).toBeFocused()
})

/** Drawn and at least partly in its timeline's view (rows drawn just out of view count as visible). */
const inView = (row: Locator) =>
  row.evaluateAll((found) =>
    found.some((element) => {
      const box = element.getBoundingClientRect()
      const view = element.closest("section")?.getBoundingClientRect()
      return view !== undefined && box.bottom > view.top && box.top < view.bottom
    }),
  )

test("the messages are one Tab stop: arrows inside, a message's buttons, then the field; typing writes there", async ({
  page,
}) => {
  const name = unique("one stop").toLowerCase().replaceAll(" ", "-")
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name,
    kind: "public",
  })
  for (const text of ["First of many", "Second of many", "Third of many"])
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: paragraph(text),
    })
  await page.goto(`/c/${channel.id}`)
  const region = page.getByRole("region", { name: `Messages in #${name}`, exact: true })
  const field = page.getByRole("textbox", { name: `Message #${name}`, exact: true })
  await expect(region.getByText("Third of many")).toBeVisible()

  // From the region, Tab passes every message's buttons and reaches the field.
  await region.focus()
  await page.keyboard.press("Tab")
  if (!(await field.evaluate((element) => element.contains(document.activeElement))))
    await page.keyboard.press("Tab")
  await expect(field).toBeFocused()
  // Back with Shift+Tab: the region, not the newest message's last button.
  await page.keyboard.press("Shift+Tab")
  if (!(await region.evaluate((element) => element === document.activeElement)))
    await page.keyboard.press("Shift+Tab")
  await expect(region).toBeFocused()

  // The arrows go into the messages; Tab reaches the focused one's buttons, then leaves.
  await page.keyboard.press("ArrowUp")
  const newest = region.getByRole("article").filter({ hasText: "Third of many" })
  await expect(newest).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(region.getByRole("article").filter({ hasText: "Second of many" })).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(
    region
      .getByRole("article")
      .filter({ hasText: "Second of many" })
      .getByRole("button", { name: "Add reaction" }),
  ).toBeFocused()

  // A letter typed on a message starts a message in the field.
  await page.keyboard.press("Shift+Tab")
  await page.keyboard.type("hi")
  await expect(field).toBeFocused()
  await expect(field).toHaveText("hi")
})

test("the Chat entry's count follows messages and read marks live, outside chat", async ({
  page,
  browser,
}) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("unread count").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const member = await anotherMember(page, browser)
  try {
    const me = await api<{ userId: string }>(member.context.request, "GET", "/api/me")
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/members`, {
      userIds: [me.userId],
    })
    const unread = async () => {
      const channels = await api<ReadonlyArray<{ unread: number }>>(
        page.request,
        "GET",
        "/api/chat/channels",
      )
      return channels.reduce((sum, one) => sum + one.unread, 0)
    }
    // The count's answer names the channel, and the page follows it once the browser is idle.
    const following = new Promise<void>((resolve) =>
      page.on("websocket", (socket) =>
        socket.on("framesent", (frame) => {
          if (String(frame.payload).includes(`channel:${channel.id}`)) resolve()
        }),
      ),
    )
    const before = await unread()
    await page.goto("/my-tasks")
    await following
    const chat = page
      .getByRole("navigation")
      .getByRole("link", { name: /^Chat( [0-9+]+ unread)?$/ })
    let last: Message | undefined
    for (const text of ["First unread", "Second unread"])
      last = await api<Message>(
        member.context.request,
        "POST",
        `/api/chat/channels/${channel.id}/messages`,
        { body: paragraph(unique(text)) },
      )
    const total = await unread()
    expect(total).toBe(before + 2)
    // No reload: the other person's messages reach the badge on a page that is not chat.
    await expect(chat).toContainText(String(total))
    // On a phone the bottom bar's Chat tab carries the same count.
    await page.setViewportSize({ width: 375, height: 800 })
    const tab = page.locator("[data-phone-bar]").getByRole("link", { name: /Chat/ })
    await expect(tab).toContainText(String(total > 99 ? "99+" : total))
    // Read elsewhere (another tab, another device): the count drops here too.
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/read`, {
      messageId: last?.id,
    })
    await expect(tab).not.toContainText(String(total))
    if (before > 0) await expect(tab).toContainText(String(before > 99 ? "99+" : before))
  } finally {
    await member.context.close()
  }
})

test("sending in a channel opened at its unread messages goes to the end and leaves nothing new", async ({
  page,
  browser,
}) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("answered").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const member = await anotherMember(page, browser)
  try {
    const me = await api<{ userId: string }>(member.context.request, "GET", "/api/me")
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/members`, {
      userIds: [me.userId],
    })
    const seen = await api<Message>(
      page.request,
      "POST",
      `/api/chat/channels/${channel.id}/messages`,
      {
        body: paragraph("Before the unread ones"),
      },
    )
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/read`, { messageId: seen.id })
    for (let index = 1; index <= 30; index++)
      await api(member.context.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
        body: paragraph(`Unread ${index}`),
      })

    await page.goto(`/c/${channel.id}`)
    // Opened at the "New" line, far above the newest message.
    await expect(page.getByRole("separator", { name: "New messages" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Jump to newest" })).toBeVisible()

    const answer = unique("My answer")
    await page.getByRole("textbox", { name: /^Message / }).click()
    await page.keyboard.type(answer)
    await page.keyboard.press("Enter")
    await expect(page.getByRole("article").filter({ hasText: answer })).toBeInViewport()
    await expect(page.getByRole("separator", { name: "New messages" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^(\d+ new|Jump to newest)$/ })).toHaveCount(0)
  } finally {
    await member.context.close()
  }
})

test("Add reaction offers the reactions, and a pick shows on the message", async ({ page }) => {
  const channel = await api<Channel>(page.request, "POST", "/api/chat/channels", {
    name: unique("react room").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const text = unique("React to me")
  await api<Message>(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(text),
  })
  await page.goto(`/c/${channel.id}`)
  const message = page.locator("article", { hasText: text })
  await message.hover()
  await message.getByRole("button", { name: "Add reaction" }).click()
  const menu = page.getByRole("menu", { name: "Add reaction" })
  await expect(menu).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Reply in thread" })).toHaveCount(0)
  await menu.getByRole("menuitem").first().click()
  await expect(message.getByRole("list", { name: "Reactions" }).getByRole("button")).toHaveCount(1)
  // From the keyboard too.
  await message.hover()
  await message.getByRole("button", { name: "Add reaction" }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu", { name: "Add reaction" })).toBeVisible()
})
