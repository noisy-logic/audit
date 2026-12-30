/**
 * The assistant's panel in use: a long conversation stays fast and an answer streams without
 * moving what is being read; stop, retry and going offline in the middle keep the question; the
 * panel beside a doc, a board and chat leaves them usable from 1024 to 1440 px and stays open from
 * page to page; Escape returns focus; two windows follow each other; a proposal whose doc someone
 * else changed is refused, not applied over their change.
 */
import { type APIRequestContext, expect, type Page, test } from "@playwright/test"
import { SQL } from "bun"
import { api, ASSISTANT_API, enableAssistant, OWNER_STATE, paragraph, unique } from "./helpers.ts"
import { shoot } from "./ai-shared.ts"
import { startMockOpenAi } from "./support/mock-openai.ts"

interface Settings {
  readonly features: Record<string, boolean>
  readonly [key: string]: unknown
}

/** The mock provider, by its address. */
interface Mock {
  readonly url: string
}

// Each test sets AI up with its own mock and puts the settings back as they were.
test.describe.configure({ mode: "serial" })

const script = (mock: Mock, body: Record<string, unknown>) =>
  fetch(`${mock.url}/__script`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ noTool: true, ...body }),
  })

/** AI on with `mock` as the default provider; the returned function puts it back. */
const setUp = async (request: APIRequestContext, mock: Mock) => {
  await enableAssistant(request)
  const previous = await api<Settings>(request, "GET", `${ASSISTANT_API}/admin/settings`)
  const provider = await api<{ id: string }>(request, "POST", `${ASSISTANT_API}/admin/providers`, {
    kind: "openai_compatible",
    name: unique("Panel mock"),
    baseUrl: `${mock.url}/v1`,
    apiKey: "sk-e2e-panel",
    chatModel: "mock-chat",
  })
  await api(request, "PUT", `${ASSISTANT_API}/admin/settings`, {
    ...previous,
    enabled: true,
    defaultProviderId: provider.id,
    allowedRoles: ["owner", "admin", "member"],
    monthlyTokenBudget: null,
    features: { ...previous.features, assistant: true },
  })
  await api(request, "PATCH", `${ASSISTANT_API}/preferences`, { enabled: true })
  return async () => {
    await api(request, "PUT", `${ASSISTANT_API}/admin/settings`, previous)
    await api(request, "DELETE", `${ASSISTANT_API}/admin/providers/${provider.id}`)
  }
}

const panel = (page: Page) => page.getByRole("complementary", { name: "Assistant", exact: true })
const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Message the assistant", exact: true })
const log = (page: Page) => page.getByRole("log", { name: "Conversation" })

/** Opens the panel beside the page unless it is open already. */
const openPanel = async (page: Page) => {
  const toggle = page.getByRole("button", { name: "Assistant", exact: true })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click()
  await expect(composer(page)).toBeVisible()
}

const pick = async (page: Page, title: string) => {
  await page.getByRole("combobox", { name: "Conversation" }).click()
  await page.getByRole("option", { name: title }).click()
}

const ask = async (page: Page, text: string) => {
  await composer(page).fill(text)
  await composer(page).press("Enter")
}

/** Many words, in paragraphs, so an answer streams for a while and fills the log. */
const prose = (words: number) =>
  Array.from({ length: words }, (_, index) =>
    index % 40 === 39 ? `word${index}.\n\n` : `word${index}`,
  ).join(" ")

test("a conversation of 200 answers stays fast, and an answer streams without moving what is read", async ({
  page,
}) => {
  test.setTimeout(300_000)
  const mock = startMockOpenAi()
  const restore = await setUp(page.request, mock)
  try {
    const long = await api<{ id: string }>(page.request, "POST", `${ASSISTANT_API}/conversations`, {
      title: unique("Long conversation"),
    })
    // Straight into the assistant's tables, as a turn stores them: through the API the 400 calls
    // would pass the provider calls one person may start in a minute.
    const url = process.env.E2E_SERVER_DATABASE_URL
    if (url === undefined) throw new Error("E2E_SERVER_DATABASE_URL is required: run `bun run e2e`")
    const db = new SQL(url)
    try {
      await db`insert into component_assistant.ai_messages (conversation_id, role, parts, created_at)
        select ${long.id}::uuid, turn.role,
          jsonb_build_array(jsonb_build_object('type', 'text', 'text',
            case when turn.role = 'user' then 'Question ' || n else ${prose(120)} end)),
          now() - interval '1 hour' + make_interval(secs => n * 2 + turn.step)
        from generate_series(1, 200) as n,
          (values ('user', 0), ('assistant', 1)) as turn(role, step)`
    } finally {
      await db.close()
    }
    const shortTitle = unique("Short conversation")
    await page.goto("/")
    await openPanel(page)
    await page.getByRole("button", { name: "New conversation" }).click()
    await script(mock, { reply: "A first answer." })
    await ask(page, shortTitle)
    await expect(log(page).getByText("A first answer.")).toBeVisible()
    const longTitle = (
      await api<ReadonlyArray<{ id: string; title: string }>>(
        page.request,
        "GET",
        `${ASSISTANT_API}/conversations`,
      )
    ).find((conversation) => conversation.id === long.id)?.title
    if (longTitle === undefined) throw new Error("the long conversation is not listed")
    await pick(page, longTitle)
    await expect(
      log(page).getByRole("article", { name: "Question 200", exact: true }),
    ).toBeVisible()
    await shoot(page, "panel-long")

    // The main thread's busy time while one answer streams, here and in the short conversation.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Performance.enable")
    // The page's own work: Playwright's assertions read the whole log while they wait, and that
    // time (DevToolsCommandDuration) grows with the log whatever the app does.
    const busy = async () => {
      const metrics = (await cdp.send("Performance.getMetrics")).metrics
      const value = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0
      return value("TaskDuration") - value("DevToolsCommandDuration")
    }
    const streamed = async (title: string, question: string) => {
      await pick(page, title)
      await expect(log(page).getByRole("article").last()).toBeVisible()
      const end = unique("end")
      await script(mock, { reply: `${prose(80)} ${end}`, pauseMs: 15 })
      const before = await busy()
      await ask(page, question)
      await expect(log(page).getByText(end)).toBeVisible()
      await expect(panel(page).getByRole("button", { name: "Send" })).toBeVisible()
      return (await busy()) - before
    }
    const runs = { short: [] as Array<number>, long: [] as Array<number> }
    for (let round = 0; round < 2; round++) {
      runs.short.push(await streamed(shortTitle, `Short ${round}`))
      runs.long.push(await streamed(longTitle, `Long ${round}`))
    }
    console.log(`[assistant] busy seconds while one answer streams: ${JSON.stringify(runs)}`)
    // Other work on the machine only adds time: each side's least is the nearest to its cost.
    expect(Math.min(...runs.long)).toBeLessThanOrEqual(
      Math.max(Math.min(...runs.short) * 1.5, Math.min(...runs.short) + 0.3),
    )

    // Opening the long conversation draws its end; the reader scrolls up while an answer streams
    // and what they read stays where it is.
    await script(mock, { reply: `${prose(160)} read-to-the-end`, pauseMs: 25 })
    await ask(page, "One more, read while it streams")
    await expect(log(page).getByRole("article").last()).toContainText("word5")
    // What is read is the turn at the top of the view, once those scrolled past are drawn: one
    // out of view has a guessed height, and moves nothing the reader sees when it is drawn.
    const reading = await log(page).evaluateHandle(async (element) => {
      element.scrollTop -= 1500
      for (let still = 0, last = Number.NaN; still < 10;) {
        await new Promise(requestAnimationFrame)
        still = element.scrollTop === last ? still + 1 : 0
        last = element.scrollTop
      }
      const top = element.getBoundingClientRect().top
      return [...element.querySelectorAll("article, [role=article]")].find(
        (turn) => turn.getBoundingClientRect().bottom > top + 1,
      )!
    })
    const at = () => reading.evaluate((turn) => turn.getBoundingClientRect().top)
    const first = await at()
    await expect(log(page).getByText("read-to-the-end")).toBeAttached()
    expect(Math.abs((await at()) - first)).toBeLessThanOrEqual(1)
  } finally {
    await restore()
    mock.stop()
  }
})

test("stop and offline in the middle keep the question, and retry answers it", async ({ page }) => {
  test.setTimeout(120_000)
  const mock = startMockOpenAi()
  const restore = await setUp(page.request, mock)
  try {
    await page.goto("/")
    await openPanel(page)
    await page.getByRole("button", { name: "New conversation" }).click()
    await script(mock, { reply: prose(200), pauseMs: 60 })

    await ask(page, "Stop me halfway")
    await expect(log(page).getByRole("article").last()).toContainText("word3")
    await shoot(page, "panel-streaming")
    await panel(page).getByRole("button", { name: "Stop", exact: true }).click()
    await expect(log(page).getByText("Stopped.", { exact: true })).toBeVisible()
    // Stop went with the answer; the focus waits in the composer.
    await expect(panel(page).getByRole("textbox", { name: "Message the assistant" })).toBeFocused()
    await shoot(page, "panel-stopped")
    await script(mock, { reply: "Answered after the stop." })
    await log(page).getByRole("button", { name: "Retry" }).click()
    await expect(log(page).getByText("Answered after the stop.")).toBeVisible()
    await expect(log(page).getByText("Stop me halfway")).toHaveCount(1)

    await script(mock, { reply: prose(200), pauseMs: 60 })
    await ask(page, "Lose the network halfway")
    await expect(log(page).getByRole("article").last()).toContainText("word3")
    await page.context().setOffline(true)
    await expect(log(page).getByRole("alert")).toContainText("You are offline")
    await shoot(page, "panel-offline")
    await page.context().setOffline(false)
    await script(mock, { reply: "Answered once back online." })
    await log(page).getByRole("button", { name: "Retry" }).click()
    await expect(log(page).getByText("Answered once back online.")).toBeVisible()

    // The provider refuses: the question stays, and retry answers it once, in the same place.
    await script(mock, { refuse: 401 })
    await ask(page, "Refused by the provider")
    await expect(log(page).getByRole("alert")).toBeVisible()
    await shoot(page, "panel-provider-error")
    await script(mock, { reply: "Answered after the refusal." })
    await log(page).getByRole("button", { name: "Retry" }).click()
    await expect(log(page).getByText("Answered after the refusal.")).toBeVisible()
    await expect(log(page).getByRole("button", { name: "Retry" })).toHaveCount(0)
    // Read again from the server, each question is there once.
    await page.reload()
    await openPanel(page)
    await pick(page, "Stop me halfway")
    for (const question of [
      "Stop me halfway",
      "Lose the network halfway",
      "Refused by the provider",
    ])
      await expect(log(page).getByText(question, { exact: true })).toHaveCount(1)
  } finally {
    await page.context().setOffline(false)
    await restore()
    mock.stop()
  }
})

test("beside a doc, a board and chat from 1024 to 1440 px the page stays usable; it stays open from page to page; Escape gives focus back", async ({
  page,
}) => {
  test.setTimeout(180_000)
  const mock = startMockOpenAi()
  const restore = await setUp(page.request, mock)
  try {
    const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
      name: unique("Beside project"),
    })
    const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
      parentId: project.id,
      title: unique("Beside doc"),
    })
    const channelName = unique("beside").toLowerCase().replaceAll(" ", "-")
    const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
      name: channelName,
      kind: "public",
    })
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: paragraph("Something to read beside the assistant."),
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/p/${project.slug}/board`)
    await openPanel(page)
    await page.getByRole("button", { name: "New conversation" }).click()
    await shoot(page, "panel-empty")
    await script(mock, { reply: "Kept from page to page." })
    await ask(page, "Follow me around")
    await expect(log(page).getByText("Kept from page to page.")).toBeVisible()

    for (const width of [1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      // The board: a card can be added beside it.
      await page.goto(`/p/${project.slug}/board`)
      await expect(panel(page)).toBeVisible()
      await expect(log(page).getByText("Kept from page to page.")).toBeVisible()
      // A column holding cards shows its "Add a task" line under the pointer.
      await page.getByRole("region", { name: "To do", exact: true }).hover()
      const quick = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
      await expect(quick).toBeInViewport()
      const card = unique(`Beside at ${width}`)
      await quick.fill(card)
      await quick.press("Enter")
      await expect(page.getByRole("button", { name: card, exact: true })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )

      // The doc: written in beside it.
      await page.goto(`/p/${project.slug}/docs/${doc.id}`)
      await expect(panel(page)).toBeVisible()
      const editor = page.locator(".ProseMirror").first()
      await expect(editor).toHaveAttribute("contenteditable", "true")
      await editor.click()
      await page.keyboard.type(`Written at ${width}. `)
      await expect(editor).toContainText(`Written at ${width}.`)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )

      // Chat: a message written beside it.
      await page.goto(`/c/${channel.id}`)
      await expect(panel(page)).toBeVisible()
      const field = page.getByRole("textbox", { name: `Message #${channelName}`, exact: true })
      await expect(field).toBeInViewport()
      await field.click()
      await page.keyboard.type(`Typed at ${width}`)
      await expect(field).toContainText(`Typed at ${width}`)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }

    // The project's weekly digest, in its settings.
    await page.goto(`/p/${project.slug}/settings`)
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible()
    await page.getByText("Weekly digest", { exact: true }).first().scrollIntoViewIfNeeded()
    await shoot(page, "settings-project-digest")

    // Escape from inside it closes it and gives focus back to its toggle.
    await composer(page).focus()
    await page.keyboard.press("Escape")
    await expect(panel(page)).toHaveCount(0)
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toBeFocused()
  } finally {
    await restore()
    mock.stop()
  }
})

test("two windows follow each other's conversations, and a proposal for a doc someone changed since is refused", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000)
  const mock = startMockOpenAi()
  const restore = await setUp(page.request, mock)
  const other = await browser.newContext({ storageState: OWNER_STATE })
  try {
    const second = await other.newPage()
    await page.goto("/")
    await openPanel(page)
    await page.getByRole("button", { name: "New conversation" }).click()
    const title = unique("Shared conversation")
    await script(mock, { reply: "Seen in both windows." })
    await ask(page, title)
    await expect(log(page).getByText("Seen in both windows.")).toBeVisible()

    await second.goto("/")
    await openPanel(second)
    await pick(second, title)
    await expect(log(second).getByText("Seen in both windows.")).toBeVisible()
    // A turn in the first window shows in the second without reloading it.
    await script(mock, { reply: "The second turn." })
    await ask(page, "And a second question")
    await expect(log(second).getByText("And a second question")).toBeVisible()
    await expect(log(second).getByText("The second turn.")).toBeVisible()

    // A doc edit proposed, the doc changed in the other window, then approved: refused, and the
    // other change stays.
    const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
      name: unique("Proposal project"),
    })
    const doc = await api<{ id: string; title: string }>(page.request, "POST", "/api/docs/import", {
      parentId: project.id,
      title: unique("Proposed doc"),
      markdown: "The first line.\n\nThe second line.",
    })
    await script(mock, {
      noTool: false,
      tool: "propose_doc_edit",
      args: { docId: doc.id, markdown: "The first line.\n\nThe assistant's line." },
      reply: "I proposed the edit.",
    })
    await page.goto(`/p/${project.slug}/docs/${doc.id}`)
    await openPanel(page)
    await ask(page, "Rewrite the second line")
    const proposal = page.getByRole("region", { name: "Edit doc", exact: true }).last()
    await expect(proposal).toBeVisible()
    await expect(proposal).toContainText("The assistant's line.")
    await shoot(page, "proposal-diff")

    await second.goto(`/p/${project.slug}/docs/${doc.id}`)
    const editor = second.locator(".ProseMirror").first()
    await expect(editor).toHaveAttribute("contenteditable", "true")
    await editor.getByText("The second line.").click()
    await second.keyboard.press("End")
    await second.keyboard.type(" Changed elsewhere.")
    await expect(page.locator(".ProseMirror").first()).toContainText("Changed elsewhere.")
    // The change is stored (the editor saves within 10 s of typing) before the proposal is approved.
    await expect
      .poll(async () => (await page.request.get(`/api/docs/${doc.id}/export/md`)).text(), {
        timeout: 15_000,
      })
      .toContain("Changed elsewhere.")

    await proposal.getByRole("button", { name: "Approve", exact: true }).click()
    await expect(proposal).toContainText("The document changed after this edit was proposed")
    await shoot(page, "proposal-refused")
    await expect(proposal.getByRole("button", { name: "Approve", exact: true })).toBeVisible()
    await expect(page.locator(".ProseMirror").first()).toContainText("Changed elsewhere.")
    await expect(page.locator(".ProseMirror").first()).not.toContainText("The assistant's line.")
  } finally {
    await other.close()
    await restore()
    mock.stop()
  }
})
