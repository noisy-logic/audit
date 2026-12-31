/**
 * The assistant's one-shot actions, with the fake provider of `ai.e2e.ts`: on texts (a doc, a
 * task's description), in chat, on the board and in the calendar. Each is absent until AI works
 * for the person, comes and goes live with the workspace's switch, the feature's and the
 * person's own, and asks the provider nothing before the person picks it. Pictures of each (offer,
 * waiting, result, error) at 1440 and 375 px, light and dark, go to `SHOTS`.
 */
import { expect, type Locator, type Page, test } from "@playwright/test"
import { mkdirSync } from "node:fs"
import {
  api,
  ASSISTANT_API,
  CALENDAR_API,
  enableAssistant,
  enableCalendar,
  OWNER_STATE,
  paragraph,
  unique,
} from "./helpers.ts"
import { startMockOpenAi } from "./support/mock-openai.ts"

/** Where pictures go, when they are wanted. */
const SHOTS = process.env["E2E_SHOTS_DIR"]

interface Settings {
  readonly features: Record<string, boolean>
  readonly [key: string]: unknown
}

type Mock = ReturnType<typeof startMockOpenAi>

const ACTIONS = `${ASSISTANT_API}/actions`

/** Each picture at both widths, light and dark; back to the desktop width after. */
const shoot = async (page: Page, name: string) => {
  if (SHOTS === undefined || SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(120)
      await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}-${width}.png` })
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: "light" })
}

const script = (mock: Mock, reply: string) =>
  fetch(`${mock.url}/__script`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reply, noTool: true }),
  })

const prompts = async (mock: Mock) =>
  (await (await fetch(`${mock.url}/__prompts`)).json()) as ReadonlyArray<string>

/** A question asked in the panel, as the calendar's actions ask. */
const ASKED = `**${ASSISTANT_API}/conversations/*/messages`

/** Holds the next call to `url` (an action by default) until `release`: the waiting state stays. */
const hold = async (page: Page, url = `**${ACTIONS}`) => {
  const gate = Promise.withResolvers<void>()
  await page.route(
    url,
    async (route) => {
      await gate.promise
      await route.continue()
    },
    { times: 1 },
  )
  return () => gate.resolve()
}

/** The next call to `url` (an action by default) fails as a refusing provider makes it fail. */
const refuse = (page: Page, url = `**${ACTIONS}`) =>
  page.route(
    url,
    (route) =>
      route.fulfill({
        status: 502,
        json: { error: { code: "provider", message: "The provider refused the request (503)." } },
      }),
    { times: 1 },
  )

/**
 * AI on with the fake provider for the spec's tests; `restore` puts the workspace's settings back
 * as they were, for the specs that set AI up from off.
 */
const setUp = async (page: Page) => {
  await enableAssistant(page.request)
  const mock = startMockOpenAi()
  const previous = await api<Settings>(page.request, "GET", `${ASSISTANT_API}/admin/settings`)
  const provider = await api<{ id: string }>(
    page.request,
    "POST",
    `${ASSISTANT_API}/admin/providers`,
    {
      kind: "openai_compatible",
      name: unique("Actions mock"),
      baseUrl: `${mock.url}/v1`,
      apiKey: "sk-e2e-actions",
      chatModel: "mock-chat",
    },
  )
  const on: Settings = {
    enabled: true,
    defaultProviderId: provider.id,
    embeddingProviderId: null,
    allowedRoles: ["owner", "admin", "member"],
    monthlyTokenBudget: null,
    conversationRetentionDays: 90,
    features: Object.fromEntries(Object.keys(previous.features).map((key) => [key, true])),
    generativeUi: false,
  }
  const settle = (settings: Settings) =>
    api(page.request, "PUT", `${ASSISTANT_API}/admin/settings`, settings)
  await settle(on)
  await api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { enabled: true })
  return {
    mock,
    on,
    settle,
    providerId: provider.id,
    restore: async () => {
      await settle(previous)
      // The proposals it made notified the owner: read, they leave the home page of the specs
      // that follow as they found it.
      await api(page.request, "POST", "/api/notifications/read-all")
      mock.stop()
    },
  }
}

const docWith = (page: Page, markdown: string) =>
  api<{ readonly id: string; readonly title: string }>(page.request, "POST", "/api/docs/import", {
    parentId: "018f0000-0000-7000-8000-000000000001",
    title: unique("Launch notes"),
    markdown,
  })

const FIRST = "Our launch is next week and we are very very excited about all of it."
const SECOND = "The second paragraph stays as it is."

/** Selects the paragraph holding `text` and opens the actions on the selection. */
const selectionActions = async (page: Page, editor: Locator, text: string) => {
  await editor.getByText(text).click({ clickCount: 3 })
  const bar = page.getByRole("toolbar", { name: "Formatting", exact: true })
  await bar.getByRole("button", { name: "Assistant actions", exact: true }).click()
}

const assistant = (page: Page) => page.getByRole("complementary", { name: "Assistant" })

test("nothing of AI shows until it works for the person; then each action comes and goes live", async ({
  page,
}) => {
  const ai = await setUp(page)
  try {
    // Connecting the provider tried it.
    const asked = await prompts(ai.mock)
    const off = { ...ai.on, enabled: false }
    await ai.settle(off)
    const doc = await docWith(page, `${FIRST}\n\n${SECOND}`)
    await page.goto(`/docs/${doc.id}`)
    const editor = page.locator(".ProseMirror").first()
    await editor.getByText(FIRST).click({ clickCount: 3 })
    const bar = page.getByRole("toolbar", { name: "Formatting", exact: true })
    await expect(bar).toBeVisible()
    await expect(bar.getByRole("button", { name: "Assistant actions" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toHaveCount(0)

    // AI turned on for the workspace: the actions come without a reload.
    await ai.settle(ai.on)
    await expect(bar.getByRole("button", { name: "Assistant actions" })).toBeVisible()
    await bar.getByRole("button", { name: "Assistant actions" }).click()
    for (const name of ["Rewrite", "Make shorter", "Fix spelling and grammar", "Translate"])
      await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible()
    await shoot(page, "text-offer")
    await page.keyboard.press("Escape")

    // The editor's feature off: its actions go, the others stay.
    await ai.settle({ ...ai.on, features: { ...ai.on.features, editor: false } })
    await editor.getByText(FIRST).click({ clickCount: 3 })
    await expect(bar.getByRole("button", { name: "Assistant actions" })).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toBeVisible()

    // The person's own switch off: nothing of it.
    await ai.settle(ai.on)
    await api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { enabled: false })
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toHaveCount(0)
    await editor.getByText(FIRST).click({ clickCount: 3 })
    await expect(bar.getByRole("button", { name: "Assistant actions" })).toHaveCount(0)
    await api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { enabled: true })
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toBeVisible()

    // Nothing above asked the provider anything.
    expect(await prompts(ai.mock)).toEqual(asked)
  } finally {
    await api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { enabled: true })
    await ai.restore()
  }
})

test("a text action previews under the selection; Replace is one undo step, Escape gives the selection back", async ({
  page,
  browser,
}) => {
  const ai = await setUp(page)
  const second = await browser.newContext({ storageState: OWNER_STATE })
  try {
    const doc = await docWith(page, `${FIRST}\n\n${SECOND}`)
    await page.goto(`/docs/${doc.id}`)
    const editor = page.locator(".ProseMirror").first()
    await expect(editor).toContainText(SECOND)

    // Waiting, then the result; nothing in the text changes before Replace.
    const rewritten = "Our launch is next week, and we are excited."
    await script(ai.mock, rewritten)
    let release = await hold(page)
    await selectionActions(page, editor, FIRST)
    await page.getByRole("menuitem", { name: "Rewrite", exact: true }).click()
    const preview = page.getByRole("region", { name: "Rewritten", exact: true })
    await expect(preview).toBeFocused()
    await expect(preview).toContainText("Writing…")
    await shoot(page, "text-waiting")
    release()
    await expect(preview).toContainText(rewritten)
    await expect(editor).toContainText(FIRST)
    await shoot(page, "text-result")
    expect((await prompts(ai.mock)).at(-1)).toContain("Rewrite the text")
    await preview.getByRole("button", { name: "Replace", exact: true }).click()
    await expect(preview).toHaveCount(0)
    await expect(editor).toContainText(rewritten)
    await expect(editor).not.toContainText("very very")
    await page.keyboard.press("ControlOrMeta+z")
    await expect(editor).toContainText(FIRST)
    await expect(editor).not.toContainText(rewritten)

    // By keyboard: the selection bar (Alt+F10), the menu, the preview; Escape discards it and
    // the same text is selected again.
    await script(ai.mock, "Launch next week; we are excited.")
    await editor.getByText(FIRST).click({ clickCount: 3 })
    await page.keyboard.press("Alt+F10")
    await page.keyboard.press("ArrowLeft")
    await expect(page.getByRole("button", { name: "Assistant actions", exact: true })).toBeFocused()
    await page.keyboard.press("Enter")
    // Open: the menu has put the focus on its first entry, and does not take it back any more.
    await expect(page.getByRole("menuitem").first()).toBeFocused()
    await page.getByRole("menuitem", { name: "Make shorter", exact: true }).focus()
    await page.keyboard.press("Enter")
    const shorter = page.getByRole("region", { name: "Shorter", exact: true })
    await expect(shorter).toContainText("Launch next week; we are excited.")
    await expect(shorter).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(shorter).toHaveCount(0)
    await expect(editor).toContainText(FIRST)
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe(FIRST)

    // Insert below puts it under the paragraph; Try again asks once more.
    await script(ai.mock, "Correct text.")
    await selectionActions(page, editor, SECOND)
    await page.getByRole("menuitem", { name: "Fix spelling and grammar", exact: true }).click()
    const fixed = page.getByRole("region", { name: "Spelling and grammar fixed", exact: true })
    await expect(fixed).toContainText("Correct text.")
    const asked = (await prompts(ai.mock)).length
    // By keyboard: the button hides while the text is made, and focus stays in the preview.
    await fixed.getByRole("button", { name: "Try again", exact: true }).focus()
    await page.keyboard.press("Enter")
    await expect.poll(async () => (await prompts(ai.mock)).length).toBe(asked + 1)
    await expect(fixed).toContainText("Correct text.")
    expect(await fixed.evaluate((region) => region.contains(document.activeElement))).toBe(true)
    await fixed.getByRole("button", { name: "Insert below", exact: true }).click()
    await expect(editor).toContainText(SECOND)
    await expect(editor.locator("p").filter({ hasText: "Correct text." })).toHaveCount(1)

    // Translate picks its language in the preview.
    await script(ai.mock, "Nuestro lanzamiento es la semana que viene.")
    await selectionActions(page, editor, FIRST)
    await page.getByRole("menuitem", { name: "Translate", exact: true }).click()
    const translation = page.getByRole("region", { name: "Translation", exact: true })
    await expect(translation).toContainText("Nuestro lanzamiento")
    await translation.getByRole("button", { name: /^Language/ }).click()
    await page.getByRole("option", { name: "Spanish", exact: true }).click()
    await expect.poll(async () => (await prompts(ai.mock)).at(-1)).toContain("into Spanish")
    await translation.getByRole("button", { name: "Discard", exact: true }).click()

    // Someone changes the selected text meanwhile: it is not written over. (Text typed at its
    // edges is not the selection's, so the change is inside it.)
    const other = await second.newPage()
    await other.goto(`/docs/${doc.id}`)
    const theirs = other.locator(".ProseMirror").first()
    await expect(theirs).toContainText(FIRST)
    await script(ai.mock, "A rewrite that must not land.")
    release = await hold(page)
    await selectionActions(page, editor, FIRST)
    await page.getByRole("menuitem", { name: "Rewrite", exact: true }).click()
    await theirs.getByText(FIRST).click()
    await other.keyboard.press("Home")
    for (let step = 0; step < "Our ".length; step += 1) await other.keyboard.press("ArrowRight")
    await other.keyboard.type("big ")
    // Their caret's name sits in the text too: the selection's own text is gone.
    await expect(editor).not.toContainText(FIRST)
    release()
    await expect(preview).toContainText("A rewrite that must not land.")
    await expect(preview).toContainText("The selected text changed since this was asked for")
    await expect(preview.getByRole("button", { name: "Replace" })).toHaveCount(0)
    await preview.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(editor).not.toContainText("A rewrite that must not land.")

    // The whole doc, from its menu: a summary goes beside the text only.
    await script(ai.mock, "The launch is next week.")
    // The doc's own menu, in its pane (the file tree has one of its own).
    await page
      .getByRole("region", { name: doc.title, exact: true })
      .getByRole("button", { name: `Actions for ${doc.title}`, exact: true })
      .click()
    // The assistant's entries in one submenu, Delete last and alone.
    await expect(page.getByRole("menuitem").last()).toHaveText("Delete")
    await page.getByRole("menuitem", { name: "Assistant", exact: true }).click()
    await page.getByRole("menuitem", { name: "Summarize", exact: true }).click()
    const summary = page.getByRole("region", { name: "Summary", exact: true })
    await expect(summary).toContainText("The launch is next week.")
    await expect(summary.getByRole("button", { name: "Replace" })).toHaveCount(0)
    await summary.getByRole("button", { name: "Discard", exact: true }).click()
  } finally {
    await second.close()
    await ai.restore()
  }
})

test("a refused text action says what to do: the budget, the provider", async ({ page }) => {
  const ai = await setUp(page)
  try {
    const doc = await docWith(page, `${FIRST}\n\n${SECOND}`)
    await page.goto(`/docs/${doc.id}`)
    const editor = page.locator(".ProseMirror").first()
    await expect(editor).toContainText(FIRST)

    // Something used this month, then a budget below it.
    await script(ai.mock, "Used.")
    await api(page.request, "POST", ACTIONS, {
      surface: "editor",
      action: "rewrite",
      selection: "Spend a little.",
    })
    await ai.settle({ ...ai.on, monthlyTokenBudget: 1 })
    await selectionActions(page, editor, FIRST)
    await page.getByRole("menuitem", { name: "Rewrite", exact: true }).click()
    // Its heading says it failed, and the failure is said once: by the alert.
    const preview = page.getByRole("region", { name: "Rewritten: no result", exact: true })
    await expect(preview.getByRole("alert")).toHaveText(
      "This month's AI budget is used up. It starts again on the 1st; an admin can raise it.",
    )
    await expect(preview.locator("[aria-live=polite]")).toHaveText("")
    await expect(preview.getByRole("button", { name: "Try again", exact: true })).toBeVisible()
    await shoot(page, "text-error")
    await preview.getByRole("button", { name: "Discard", exact: true }).click()

    const broken = await api<{ id: string }>(
      page.request,
      "POST",
      `${ASSISTANT_API}/admin/providers`,
      {
        kind: "openai_compatible",
        name: unique("Broken mock"),
        baseUrl: `${ai.mock.url}/broken/v1`,
        apiKey: "sk-e2e-broken",
        chatModel: "mock-chat",
      },
    )
    await ai.settle({ ...ai.on, defaultProviderId: broken.id })
    await selectionActions(page, editor, FIRST)
    await page.getByRole("menuitem", { name: "Rewrite", exact: true }).click()
    await expect(preview.getByRole("alert")).toContainText(
      "The AI provider refused the request. Try again; if it goes on, ask an admin to test the provider.",
    )
    await expect(editor).toContainText(FIRST)
  } finally {
    await ai.restore()
  }
})

test("a task's description takes the actions on its whole text", async ({ page }) => {
  const ai = await setUp(page)
  try {
    const project = await api<{ id: string; defaultBoardId: string }>(
      page.request,
      "POST",
      "/api/projects",
      { name: unique("Actions project") },
    )
    const task = await api<{ id: string }>(
      page.request,
      "POST",
      `/api/boards/${project.defaultBoardId}/tasks`,
      { title: unique("Write the launch post"), description: paragraph(FIRST) },
    )
    await page.goto(`/t/${task.id}`)
    await page.getByRole("button", { name: "Edit description", exact: true }).click()
    const field = page.getByRole("textbox", { name: "Description" })
    await expect(field).toContainText(FIRST)
    await script(ai.mock, "Launch next week.")
    await page.getByRole("button", { name: "More for Description", exact: true }).click()
    await shoot(page, "task-offer")
    const release = await hold(page)
    await page.getByRole("menuitem", { name: "Make shorter", exact: true }).click()
    const shorter = page.getByRole("region", { name: "Shorter", exact: true })
    await expect(shorter).toContainText("Writing…")
    await shoot(page, "task-waiting")
    release()
    await expect(shorter).toContainText("Launch next week.")
    await shoot(page, "task-result")
    await shorter.getByRole("button", { name: "Replace", exact: true }).click()
    await expect(field).toContainText("Launch next week.")
    await expect(field).not.toContainText("very very")

    await refuse(page)
    await page.getByRole("button", { name: "More for Description", exact: true }).click()
    await page.getByRole("menuitem", { name: "Fix spelling and grammar", exact: true }).click()
    const fixed = page.getByRole("region", {
      name: "Spelling and grammar fixed: no result",
      exact: true,
    })
    await expect(fixed.getByRole("alert")).toContainText("The AI provider refused the request.")
    await shoot(page, "task-error")
    await fixed.getByRole("button", { name: "Discard", exact: true }).click()
    await expect(field).toContainText("Launch next week.")
  } finally {
    await ai.restore()
  }
})

test("chat: a channel and a thread are summarized in the panel; a drafted reply is never sent", async ({
  page,
}) => {
  const ai = await setUp(page)
  try {
    const name = unique("launch room").toLowerCase().replaceAll(" ", "-")
    const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
      name,
      kind: "public",
    })
    const root = await api<{ id: string }>(
      page.request,
      "POST",
      `/api/chat/channels/${channel.id}/messages`,
      { body: paragraph("We ship on Friday. Who writes the notes?") },
    )
    // The assistant's code held back: the conversation's menu, opened before its actions are
    // there, gets them once they come, above what removes it (Delete, Archive) and below the rest.
    const arrive = await hold(page, "**/components/assistant/*/web.js")
    await page.goto(`/c/${channel.id}`, { waitUntil: "domcontentloaded" })
    await page.getByRole("button", { name: "Conversation actions", exact: true }).click()
    const menu = page.getByRole("menu")
    const first = await menu.getByRole("menuitem").first().textContent()
    await expect(menu.getByRole("menuitem", { name: "Summarize the conversation" })).toHaveCount(0)
    arrive()
    await expect(menu.getByRole("menuitem", { name: "Summarize the conversation" })).toBeVisible()
    await expect(menu.getByRole("menuitem").last()).toHaveAccessibleName("Archive")
    await expect(menu.getByRole("menuitem").first()).toHaveText(first ?? "")
    await page.keyboard.press("Escape")
    // The message field's hint stays on one line on a phone.
    await expect(
      page.getByRole("button", { name: `More for Message #${name}`, exact: true }),
    ).toBeVisible()
    await shoot(page, "chat-field")
    await script(ai.mock, "The team ships on Friday; the notes have no owner yet.")
    const release = await hold(page)
    await page.getByRole("button", { name: "Conversation actions", exact: true }).click()
    await page.getByRole("menuitem", { name: "Summarize the conversation", exact: true }).click()
    const panel = assistant(page)
    await expect(panel.getByText(`Summarize #${name}`)).toBeVisible()
    await shoot(page, "chat-waiting")
    release()
    await expect(panel.getByText("The team ships on Friday")).toBeVisible()
    await shoot(page, "chat-result")
    expect((await prompts(ai.mock)).at(-1)).toContain("Summarize this channel conversation")
    await page.keyboard.press("Escape")

    await refuse(page)
    await page.getByRole("button", { name: "Conversation actions", exact: true }).click()
    await page.getByRole("menuitem", { name: "Summarize the conversation", exact: true }).click()
    await expect(panel.getByRole("alert")).toContainText("The provider refused the request (503).")
    await shoot(page, "chat-error")
    await panel.getByRole("button", { name: "Close Assistant", exact: true }).click()

    // A reply drafted into the field: nothing is posted.
    const before = await api<{ messages: ReadonlyArray<unknown> }>(
      page.request,
      "GET",
      `/api/chat/channels/${channel.id}/messages`,
    )
    await script(ai.mock, "I can write the notes.")
    await page.getByRole("button", { name: `More for Message #${name}`, exact: true }).click()
    await shoot(page, "chat-offer")
    await page.getByRole("menuitem", { name: "Draft a reply", exact: true }).click()
    const composer = page.getByRole("textbox", { name: `Message #${name}`, exact: true })
    await expect(composer).toContainText("I can write the notes.")
    const after = await api<{ messages: ReadonlyArray<unknown> }>(
      page.request,
      "GET",
      `/api/chat/channels/${channel.id}/messages`,
    )
    expect(after.messages.length).toBe(before.messages.length)

    // A thread: its own messages.
    await page.goto(`/c/${channel.id}/t/${root.id}`)
    const thread = page.getByRole("complementary", { name: "Thread", exact: true })
    await script(ai.mock, "One question: who writes the notes.")
    await thread.getByRole("button", { name: "More for Reply in thread", exact: true }).click()
    await page.getByRole("menuitem", { name: "Summarize the conversation", exact: true }).click()
    await expect(assistant(page).getByText("Summarize this thread")).toBeVisible()
    await expect(assistant(page).getByText("One question: who writes the notes.")).toBeVisible()
    expect((await prompts(ai.mock)).at(-1)).toContain("Summarize this thread")
  } finally {
    await ai.restore()
  }
})

test("board: a column is summarized and triaged, a task broken down, as proposals", async ({
  page,
}) => {
  const ai = await setUp(page)
  try {
    const project = await api<{ id: string; slug: string; defaultBoardId: string }>(
      page.request,
      "POST",
      "/api/projects",
      { name: unique("Triage project") },
    )
    const board = await api<{ columns: ReadonlyArray<{ id: string; name: string }> }>(
      page.request,
      "GET",
      `/api/boards/${project.defaultBoardId}`,
    )
    const [first, second] = board.columns
    if (first === undefined || second === undefined) throw new Error("the board has no columns")
    const task = await api<{ id: string }>(
      page.request,
      "POST",
      `/api/boards/${project.defaultBoardId}/tasks`,
      { title: "Plan the launch", columnId: first.id },
    )
    await page.goto(`/p/${project.slug}/board`)

    await script(ai.mock, "One task waits: Plan the launch.")
    await page.getByRole("button", { name: `${first.name} options`, exact: true }).click()
    await shoot(page, "board-offer")
    const release = await hold(page)
    await page.getByRole("menuitem", { name: "Summarize the column", exact: true }).click()
    await expect(assistant(page).getByText(`Summarize the column ${first.name}`)).toBeVisible()
    await shoot(page, "board-waiting")
    release()
    await expect(assistant(page).getByText("One task waits: Plan the launch.")).toBeVisible()
    await shoot(page, "board-result")
    await page.keyboard.press("Escape")

    await refuse(page)
    await page.getByRole("button", { name: `${first.name} options`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Summarize the column", exact: true }).click()
    await expect(assistant(page).getByRole("alert")).toContainText(
      "The provider refused the request (503).",
    )
    await shoot(page, "board-error")
    await page.keyboard.press("Escape")

    await script(
      ai.mock,
      JSON.stringify({
        summary: "Plan the launch is under way.",
        suggestions: [{ type: "move", taskId: task.id, columnId: second.id }],
      }),
    )
    await page.getByRole("button", { name: `${first.name} options`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Triage the column", exact: true }).click()
    await expect(assistant(page).getByText("Plan the launch is under way.")).toBeVisible()
    await expect(assistant(page).getByRole("region", { name: /^Move task/ })).toBeVisible()
    await assistant(page).getByRole("button", { name: "Close Assistant", exact: true }).click()

    await script(
      ai.mock,
      JSON.stringify({
        summary: "Two steps.",
        suggestions: [
          { type: "subtask", title: "Draft the post" },
          { type: "subtask", title: "Pick the date" },
        ],
      }),
    )
    await page
      .getByRole("button", { name: /^Actions for #\d+$/ })
      .first()
      .click()
    await shoot(page, "breakdown-offer")
    await page.getByRole("menuitem", { name: "Break down into subtasks", exact: true }).click()
    await expect(assistant(page).getByText("Two steps.")).toBeVisible()
    await expect(assistant(page).getByRole("region", { name: /^Create task/ })).toHaveCount(2)
    await shoot(page, "breakdown-result")
  } finally {
    await ai.restore()
  }
})

test("calendar: an event's agenda and preparation, and the week, through its own menus", async ({
  page,
}) => {
  await enableCalendar(page.request)
  const ai = await setUp(page)
  try {
    const calendar = await api<{ id: string }>(page.request, "POST", `${CALENDAR_API}/calendars`, {
      name: unique("Actions calendar"),
      color: "#336699",
      teamId: null,
    })
    const title = unique("Launch review")
    const start = new Date(Date.now() + 86_400_000)
    const event = await api<{ eventId: string }>(
      page.request,
      "POST",
      `${CALENDAR_API}/calendars/${calendar.id}/events`,
      {
        title,
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
        allDay: false,
        timezone: "UTC",
        rrule: null,
        location: "",
        description: null,
        attendees: [],
        reminders: [],
      },
    )
    await page.goto(`/x/calendar/?event=${event.eventId}`)
    const sheet = page.getByRole("dialog")
    await script(ai.mock, "1. Status (10 min)\n2. Risks (20 min)")
    await sheet.getByRole("button", { name: `More for ${title}`, exact: true }).click()
    await shoot(page, "calendar-offer")
    const release = await hold(page, ASKED)
    const asked = page.waitForRequest(ASKED)
    await page.getByRole("menuitem", { name: "Suggest an agenda", exact: true }).click()
    await expect(sheet).toHaveCount(0)
    const panel = assistant(page)
    // Asked as the person would ask it; the event and its dates go to the model as context.
    await expect(panel.getByText(`Suggest an agenda for ${title}, tomorrow at `)).toBeVisible()
    await expect(panel.getByText(event.eventId)).toHaveCount(0)
    const sent: unknown = (await asked).postDataJSON()
    expect(sent).toMatchObject({
      context: expect.arrayContaining([
        { kind: "calendar:event", id: event.eventId, title },
        expect.objectContaining({
          kind: "period",
          id: `${start.toISOString()}/${new Date(start.getTime() + 3_600_000).toISOString()}`,
        }),
      ]),
    })
    await shoot(page, "calendar-waiting")
    release()
    await expect(panel.getByText("Risks (20 min)")).toBeVisible()
    await shoot(page, "calendar-result")
    await page.keyboard.press("Escape")

    await refuse(page, ASKED)
    await page.getByRole("button", { name: "More for these days", exact: true }).click()
    await page.getByRole("menuitem", { name: "Summarize the week", exact: true }).click()
    await expect(panel.getByRole("alert")).toContainText("The provider refused the request (503).")
    await shoot(page, "calendar-error")

    // Retry asks the same question once more, in place of the refused answer.
    await script(ai.mock, "A quiet week with one review.")
    await panel.getByRole("button", { name: "Retry", exact: true }).click()
    await expect(panel.getByText(/^Summarize my calendar for /)).toBeVisible()
    await expect(panel.getByText("A quiet week with one review.")).toBeVisible()
  } finally {
    await ai.restore()
  }
})
