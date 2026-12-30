/**
 * The user's decision: nobody sees anything of AI without a usable provider, with AI off for the
 * workspace, or with AI off for the person; not on any page, not in the palette, not by its
 * shortcut. The one exception is the admin page that connects a provider, and a person who turned
 * AI off keeps the switch that turns it on again. A change shows on the pages already open, and
 * nothing reaches the provider until the person asks something.
 */
import { expect, type Page, test } from "@playwright/test"
import {
  api,
  ASSISTANT_API,
  enableAssistant,
  enableCalendar,
  paragraph,
  unique,
} from "./helpers.ts"
import { shoot } from "./ai-shared.ts"
import { startMockOpenAi } from "./support/mock-openai.ts"

interface Settings {
  readonly enabled: boolean
  readonly defaultProviderId: string | null
  readonly features: Record<string, boolean>
  readonly [key: string]: unknown
}

const toggle = (page: Page) => page.getByRole("button", { name: "Assistant", exact: true })
const panel = (page: Page) => page.getByRole("complementary", { name: "Assistant", exact: true })
/** Anything the person could act on that names the assistant or AI. */
const named = /assistant|\bAI\b/i

/** Every page a person reaches, by its address. */
const pagesOf = (paths: {
  readonly slug: string
  readonly taskId: string
  readonly docId: string
  readonly channelId: string
}) =>
  [
    ["home", "/"],
    ["board", `/p/${paths.slug}/board`],
    ["task", `/t/${paths.taskId}`],
    ["doc", `/p/${paths.slug}/docs/${paths.docId}`],
    ["chat", `/c/${paths.channelId}`],
    ["calendar", "/x/calendar/"],
    ["search", "/search?q=anything"],
    ["settings", "/settings"],
    ["admin", "/admin"],
  ] as const

/** Nothing of AI on `path`: no toggle, panel, button or menu entry, none in the palette. */
const expectNothing = async (page: Page, name: string, path: string) => {
  // The assistant's code has loaded and answered: what it would add would be there by now.
  const loaded = page.waitForResponse(
    (response) => /\/components\/assistant\/[^/]+\/web\.js(\?|$)/.test(response.url()),
    { timeout: 15_000 },
  )
  await page.goto(path)
  await loaded
  await expect(page.getByRole("main"), name).toBeVisible()
  // The page has settled: its heading, or a doc's editor, is drawn.
  await expect(
    page.getByRole("heading", { level: 1 }).or(page.locator(".ProseMirror")).first(),
    name,
  ).toBeVisible()
  await expect(toggle(page), name).toHaveCount(0)
  await expect(panel(page), name).toHaveCount(0)
  await expect(page.getByRole("button", { name: named }), name).toHaveCount(0)
  await expect(page.getByRole("main").getByRole("link", { name: named }), name).toHaveCount(0)
  // Its shortcut does nothing.
  await page.locator("body").press("ControlOrMeta+Shift+L")
  await expect(panel(page), name).toHaveCount(0)
}

const expectNotInPalette = async (page: Page) => {
  await page.locator("body").press("ControlOrMeta+k")
  const palette = page.getByRole("dialog", { name: "Search or run a command" })
  await palette.getByRole("combobox").fill("assistant")
  await expect(palette.getByRole("option", { name: "Ask the assistant" })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(palette).toHaveCount(0)
}

test("nothing of AI shows without a usable provider or with AI off for the workspace or the person, and it comes and goes on open pages", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await enableAssistant(page.request)
  await enableCalendar(page.request)
  const mock = startMockOpenAi()
  const previous = await api<Settings>(page.request, "GET", `${ASSISTANT_API}/admin/settings`)
  let providerId: string | undefined
  const settings = (change: Partial<Settings>) =>
    api(page.request, "PUT", `${ASSISTANT_API}/admin/settings`, {
      ...previous,
      allowedRoles: ["owner", "admin", "member"],
      features: { ...previous.features, assistant: true },
      ...change,
    })
  const requests = async () => (await fetch(`${mock.url}/__requests`)).json()
  const personal = (enabled: boolean) =>
    api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { enabled })
  try {
    const project = await api<{ id: string; slug: string; defaultBoardId: string }>(
      page.request,
      "POST",
      "/api/projects",
      { name: unique("Plain project") },
    )
    const task = await api<{ id: string }>(
      page.request,
      "POST",
      `/api/boards/${project.defaultBoardId}/tasks`,
      { title: unique("Plain task") },
    )
    const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
      parentId: project.id,
      title: unique("Plain doc"),
    })
    const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
      name: unique("plain-room").toLowerCase().replaceAll(" ", "-"),
      kind: "public",
    })
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: paragraph("A message on a plain page."),
    })
    const pages = pagesOf({
      slug: project.slug,
      taskId: task.id,
      docId: doc.id,
      channelId: channel.id,
    })

    // No usable provider: on for the workspace and the person, but no default provider.
    await personal(true)
    await settings({ enabled: true, defaultProviderId: null })
    for (const [name, path] of pages) await expectNothing(page, `no provider: ${name}`, path)
    await expectNotInPalette(page)
    // The admin page that connects a provider stays; it says what is missing.
    await page.goto("/admin/x/assistant")
    await expect(
      page.getByRole("button", { name: /^(Connect|Add provider)$/ }).first(),
    ).toBeVisible()
    await shoot(page, "admin-no-provider")
    // The person's own settings are not offered while there is nothing to use.
    await page.goto("/settings")
    await expect(page.getByRole("link", { name: "Assistant", exact: true })).toHaveCount(0)

    // A provider makes it usable, live, on the page that is open.
    await page.goto(`/p/${project.slug}/board`)
    await expect(toggle(page)).toHaveCount(0)
    const provider = await api<{ id: string }>(
      page.request,
      "POST",
      `${ASSISTANT_API}/admin/providers`,
      {
        kind: "openai_compatible",
        name: unique("Availability mock"),
        baseUrl: `${mock.url}/v1`,
        apiKey: "sk-e2e-availability",
        chatModel: "mock-chat",
      },
    )
    providerId = provider.id
    const connected = await requests()
    await settings({ enabled: true, defaultProviderId: provider.id })
    await expect(toggle(page)).toBeVisible()
    await toggle(page).click()
    await expect(panel(page)).toBeVisible()

    // Off for the workspace: the open panel and its toggle go at once.
    await settings({ enabled: false, defaultProviderId: provider.id })
    await expect(panel(page)).toHaveCount(0)
    await expect(toggle(page)).toHaveCount(0)
    for (const [name, path] of pages) await expectNothing(page, `workspace off: ${name}`, path)
    await expectNotInPalette(page)
    await page.goto("/admin/x/assistant")
    await expect(page.getByRole("switch", { name: "AI enabled", exact: true })).not.toBeChecked()

    // On again, live.
    await page.goto(`/p/${project.slug}/board`)
    await settings({ enabled: true, defaultProviderId: provider.id })
    await expect(toggle(page)).toBeVisible()

    // Off for the person: everything goes but the switch in their own settings.
    await personal(false)
    await expect(toggle(page)).toHaveCount(0)
    for (const [name, path] of pages) {
      if (name === "settings") continue
      await expectNothing(page, `person off: ${name}`, path)
    }
    await expectNotInPalette(page)
    await page.goto("/settings/x/assistant")
    const own = page.getByRole("switch", { name: "Use AI", exact: true })
    await expect(own).not.toBeChecked()
    await shoot(page, "settings-person-off")
    await expect(page.getByRole("switch", { name: "Generated answers" })).toHaveCount(0)
    await expect(toggle(page)).toHaveCount(0)
    // Turned on from there, it is back on this page at once.
    await own.press("Space")
    await expect(own).toBeChecked()
    await expect(toggle(page)).toBeVisible()

    // Nothing above was a question: the provider was never called.
    expect(await requests()).toBe(connected)
  } finally {
    await personal(true)
    await api(page.request, "PUT", `${ASSISTANT_API}/admin/settings`, previous)
    if (providerId !== undefined)
      await api(page.request, "DELETE", `${ASSISTANT_API}/admin/providers/${providerId}`)
    mock.stop()
  }
})
