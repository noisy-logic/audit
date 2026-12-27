import { expect, test, type Page } from "@playwright/test"
import { mkdir } from "node:fs/promises"
import {
  api,
  ASSISTANT_API,
  BASE_URL,
  enableAssistant,
  randomProjectKey,
  unique,
} from "./helpers.ts"
import { startMockOpenAi } from "./support/mock-openai.ts"

interface Provider {
  readonly id: string
}
interface Settings {
  readonly features: Record<string, boolean>
  readonly [key: string]: unknown
}

const MARKER = "# Generated blocks"
const SHOTS = "/tmp/audit-shots/genui"

const ANSWER = [
  "Here is where the work stands.",
  "",
  "```openui-lang",
  "root = Stack([figures, table, chart, next])",
  'figures = Figures([Figure("Open", 14), Figure("Overdue", 2, "since Monday", "negative")])',
  'table = Table(["Column", "Tasks"], [["To do", 3], ["Doing", 4], ["Review", 7]])',
  'chart = BarChart("Open tasks by column", ["To do", "Doing", "Review"], [Series("Tasks", [3, 4, 7])])',
  'next = Buttons([Button("Show the overdue tasks", @ToAssistant("Which tasks are overdue?"))])',
  "```",
  "",
  "Most open work sits in Review.",
].join("\n")

const prompts = async (mockUrl: string) =>
  (await (await fetch(`${mockUrl}/__prompts`)).json()) as ReadonlyArray<string>

/** Screenshots in light and dark, at desktop and phone width, for review. */
const shoot = async (page: Page, name: string, fullPage = false) => {
  for (const colorScheme of ["light", "dark"] as const) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(150)
      await page.screenshot({ path: `${SHOTS}/${name}-${colorScheme}-${width}.png`, fullPage })
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.emulateMedia({ colorScheme: "light" })
}

const ask = async (page: Page, text: string) => {
  const composer = page.getByRole("textbox", { name: "Message the assistant", exact: true })
  await composer.fill(text)
  await composer.press("Enter")
  await expect(page.getByText("The assistant replied.", { exact: true })).toBeAttached()
}

/** Opens the assistant on the home page; from 1024 px it may still be docked open from before. */
const openAssistant = async (page: Page) => {
  await page.goto("/")
  const toggle = page.getByRole("button", { name: "Assistant", exact: true })
  await expect(toggle).toBeVisible()
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click()
  await expect(
    page.getByRole("textbox", { name: "Message the assistant", exact: true }),
  ).toBeVisible()
}

test("answers with a generated table, chart and button; each switch turns them off", async ({
  page,
}) => {
  await enableAssistant(page.request)
  const mock = startMockOpenAi()
  // Other specs set AI up from the off state, so it is put back as it was.
  const previous = await api<Settings>(page.request, "GET", `${ASSISTANT_API}/admin/settings`)
  // Nothing the app does may reach a host other than its own.
  const outside: Array<string> = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return
    if (url.origin !== new URL(BASE_URL).origin) outside.push(request.url())
  })
  try {
    await fetch(`${mock.url}/__script`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reply: ANSWER, noTool: true }),
    })
    const provider = await api<Provider>(page.request, "POST", `${ASSISTANT_API}/admin/providers`, {
      kind: "openai_compatible",
      name: unique("Generative mock"),
      baseUrl: `${mock.url}/v1`,
      apiKey: "sk-e2e-generative",
      chatModel: "mock-chat",
    })
    const settings = {
      enabled: true,
      defaultProviderId: provider.id,
      embeddingProviderId: null,
      allowedRoles: ["owner", "admin", "member"],
      monthlyTokenBudget: null,
      conversationRetentionDays: 90,
      features: { ...previous.features, assistant: true },
      generativeUi: true,
    }
    await api(page.request, "PUT", `${ASSISTANT_API}/admin/settings`, settings)
    await api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { generativeUi: true })

    await openAssistant(page)
    await ask(page, "How is the work going?")
    const block = page.getByRole("region", { name: "Generated content" }).last()
    await expect(block.getByRole("table")).toBeVisible()
    await expect(block.getByRole("img", { name: /^Open tasks by column/ })).toBeVisible()
    await expect(block.getByText("Overdue", { exact: true })).toBeVisible()
    await expect(page.getByText("Most open work sits in Review.")).toBeVisible()
    expect((await prompts(mock.url)).at(-1)).toContain(MARKER)
    await mkdir(SHOTS, { recursive: true })
    await shoot(page, "answer")

    // Docked from 1024 px: the page stays usable beside it, and it stays open across pages.
    await expect(page.getByRole("complementary", { name: "Assistant" })).toBeVisible()
    const project = await api<{ readonly key: string }>(page.request, "POST", "/api/projects", {
      key: randomProjectKey(),
      name: unique("Docked project"),
    })
    for (const [name, path] of [
      ["board", `/p/${project.key}/board`],
      ["chat", "/chat"],
      ["docs", "/docs"],
    ] as const) {
      await page.goto(path)
      await expect(page.getByRole("complementary", { name: "Assistant" })).toBeVisible()
      await page.screenshot({ path: `${SHOTS}/docked-${name}-1280.png` })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        1280,
      )
    }
    await openAssistant(page)
    await page.getByRole("combobox", { name: "Conversation" }).click()
    await page.getByRole("option", { name: "How is the work going?" }).click()

    // The button sends its question as the person's visible message, only on click.
    const before = (await prompts(mock.url)).length
    await block.getByRole("button", { name: "Show the overdue tasks" }).click()
    await expect(
      page.getByRole("log", { name: "Conversation" }).getByText("Which tasks are overdue?"),
    ).toBeVisible()
    await expect.poll(async () => (await prompts(mock.url)).length).toBe(before + 1)

    // Off for this person: no instructions, and earlier answers read as text.
    await page.keyboard.press("Escape")
    await page.goto("/x/assistant/settings")
    const personal = page.getByRole("switch", { name: "Generated answers", exact: true })
    await expect(personal).toBeChecked()
    await shoot(page, "settings-personal", true)
    await personal.click()
    await expect(personal).not.toBeChecked()
    await openAssistant(page)
    await ask(page, "And now?")
    expect((await prompts(mock.url)).at(-1)).not.toContain(MARKER)
    await expect(page.getByRole("region", { name: "Generated content" })).toHaveCount(0)
    await expect(
      page.getByRole("log", { name: "Conversation" }).getByRole("table").last(),
    ).toBeVisible()

    // Off for the workspace: the personal switch is disabled with the reason, nobody gets them.
    await api(page.request, "PATCH", `${ASSISTANT_API}/preferences`, { generativeUi: true })
    await page.keyboard.press("Escape")
    await page.goto("/x/assistant/admin")
    await page.getByRole("heading", { name: "Answers" }).scrollIntoViewIfNeeded()
    await shoot(page, "settings-admin")
    await page.getByRole("switch", { name: "Generated answers", exact: true }).click()
    await page.getByRole("button", { name: "Save", exact: true }).click()
    await expect(page.getByText("AI settings saved", { exact: true })).toBeVisible()
    await page.goto("/x/assistant/settings")
    await expect(page.getByText(/Generated answers are off for this workspace/)).toBeVisible()
    await expect(
      page.getByRole("switch", { name: "Generated answers", exact: true }),
    ).toBeDisabled()
    await shoot(page, "settings-personal-workspace-off", true)
    const refused = await page.request.fetch(`${ASSISTANT_API}/preferences`, {
      method: "PATCH",
      data: { generativeUi: true },
      headers: { origin: BASE_URL },
    })
    expect(refused.status()).toBe(403)
    await openAssistant(page)
    await ask(page, "Once more?")
    expect((await prompts(mock.url)).at(-1)).not.toContain(MARKER)

    expect(outside).toEqual([])
  } finally {
    await api(page.request, "PUT", `${ASSISTANT_API}/admin/settings`, previous)
    mock.stop()
  }
})
