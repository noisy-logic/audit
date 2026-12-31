import { expect, test } from "@playwright/test"
import { api, ASSISTANT_API, enableAssistant, unique } from "./helpers.ts"
import { startMockOpenAi } from "./support/mock-openai.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface BoardSummary {
  readonly id: string
  readonly columns: ReadonlyArray<{ readonly id: string; readonly name: string }>
}

const PROVIDER_KEY = "sk-e2e-mock-Zq81Lw4x"

test("a provider whose key or model is missing says so in the form, and nothing is kept", async ({
  page,
}) => {
  await enableAssistant(page.request)
  const mock = startMockOpenAi()
  const script = (values: object) =>
    fetch(`${mock.url}/__script`, { method: "POST", body: JSON.stringify(values) })
  const providers = () =>
    api<ReadonlyArray<{ id: string; chatModel: string }>>(
      page.request,
      "GET",
      `${ASSISTANT_API}/admin/providers`,
    )
  try {
    const before = (await providers()).length
    await page.goto("/admin/x/assistant")
    if (before > 0) await page.getByRole("button", { name: "Add provider", exact: true }).click()
    await page.getByRole("button", { name: /^Provider/ }).click()
    await page.getByRole("option", { name: "OpenAI-compatible", exact: true }).click()
    await page.getByLabel("Base URL", { exact: true }).fill(`${mock.url}/v1`)
    const key = page.getByLabel("API key (optional)", { exact: true })
    await key.fill("sk-mistyped")
    const connect = page.getByRole("button", { name: "Connect", exact: true })

    await script({ refuse: 401 })
    await connect.click()
    await expect(page.getByRole("alert")).toContainText("did not accept this key")
    // What was typed is still there to put right.
    await expect(key).toHaveValue("sk-mistyped")
    expect(await providers()).toHaveLength(before)

    await script({ noList: true })
    await connect.click()
    await expect(page.getByRole("alert")).toContainText("does not list its models")
    await page.getByLabel("Chat model", { exact: true }).fill("local-model")
    await connect.click()
    await expect(page.getByText("Provider connected", { exact: true })).toBeVisible()
    const added = (await providers()).find((provider) => provider.chatModel === "local-model")
    await api(page.request, "DELETE", `${ASSISTANT_API}/admin/providers/${added?.id}`)
  } finally {
    mock.stop()
  }
})

test("the assistant proposes a task and approving it adds the task to the board", async ({
  page,
}) => {
  await enableAssistant(page.request)
  const mock = startMockOpenAi()
  try {
    const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
      name: unique("Assistant project"),
    })
    const [board] = await api<ReadonlyArray<BoardSummary>>(
      page.request,
      "GET",
      `/api/projects/${project.id}/boards`,
    )
    const column = board?.columns[0]
    if (board === undefined || column === undefined)
      throw new Error("the new project has no board column")

    const title = unique("Assistant task")
    const scripted = await fetch(`${mock.url}/__script`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        boardId: board.id,
        title,
        description: "Created from the assistant e2e test.",
        reply: "I proposed the task. Approve it to add it to the board.",
      }),
    })
    expect(scripted.ok).toBe(true)

    // Connect the mock as the workspace's first provider: where it is and its key, nothing else.
    const providers = () =>
      api<ReadonlyArray<{ id: string; chatModel: string }>>(
        page.request,
        "GET",
        `${ASSISTANT_API}/admin/providers`,
      )
    for (const left of await providers())
      await api(page.request, "DELETE", `${ASSISTANT_API}/admin/providers/${left.id}`)
    await page.goto("/admin/x/assistant")
    await page.getByRole("button", { name: /^Provider/ }).click()
    await page.getByRole("option", { name: "OpenAI-compatible", exact: true }).click()
    await page.getByLabel("Base URL", { exact: true }).fill(`${mock.url}/v1`)
    await page.getByLabel("API key (optional)", { exact: true }).fill(PROVIDER_KEY)
    const settings = page.locator(".ai-settings")
    await settings.evaluate((element) => element.setAttribute("data-same-page", ""))
    await page.getByRole("button", { name: "Connect", exact: true }).click()
    await expect(page.getByText("Provider connected", { exact: true })).toBeVisible()
    await expect(page.getByText("Answers come from mock-chat.", { exact: true })).toBeVisible()
    // The assistant is there for everyone from now on; its settings page is not drawn again for
    // that, which would show what was stored before and drop what is being typed.
    await expect(page.getByRole("button", { name: "Assistant", exact: true })).toBeVisible()
    await expect(settings).toHaveAttribute("data-same-page", "")
    await expect(
      page.getByRole("button", { name: "Default provider OpenAI-compatible", exact: true }),
    ).toBeVisible()

    // The key is shown only as its last four characters.
    await expect(page.getByText(/••••Lw4x/).first()).toBeVisible()
    await expect(page.locator("body")).not.toContainText(PROVIDER_KEY)

    // It answers everyone from now on, and chatting is one press away.
    await expect(page.getByRole("switch", { name: "AI enabled", exact: true })).toBeChecked()
    await page.getByRole("button", { name: "Start chatting", exact: true }).click()
    await expect(
      page.getByRole("textbox", { name: "Message the assistant", exact: true }),
    ).toBeVisible()
    await page.keyboard.press("Escape")

    // Its other models are there to pick, and a picked one applies at once.
    const model = page.getByRole("combobox", { name: "Model of OpenAI-compatible", exact: true })
    await expect(model).toHaveValue("mock-chat")
    await model.click()
    await expect(page.getByRole("option")).toHaveText(["mock-chat", "mock-chat-large"])
    await page.getByRole("option", { name: "mock-chat-large", exact: true }).click()
    await expect(page.getByText("Answers come from mock-chat-large.")).toBeVisible()
    expect((await providers()).map((provider) => provider.chatModel)).toEqual(["mock-chat-large"])

    // Ask the assistant on the project board.
    await page.goto(`/p/${project.slug}/board`)
    await page.getByRole("button", { name: "Assistant", exact: true }).click()
    const composer = page.getByRole("textbox", { name: "Message the assistant", exact: true })
    await composer.fill(`Create a task called "${title}"`)
    await composer.press("Enter")

    await expect(page.getByText("Assistant: I proposed the task.", { exact: true })).toBeAttached()
    const proposal = page.getByRole("region", { name: "Create task", exact: true })
    await expect(proposal).toBeVisible()
    await expect(proposal).toContainText(title)
    await proposal.screenshot({ path: "test-results/ai-proposal-card.png" })

    await proposal.getByRole("button", { name: "Approve", exact: true }).click()
    await expect(proposal).toContainText("Approved")

    // The panel stays open over the board; close it to see the board.
    await page.keyboard.press("Escape")
    await page.reload()
    const columnRegion = page.getByRole("region", { name: column.name, exact: true })
    await expect(columnRegion.getByRole("button", { name: title, exact: true })).toBeVisible()
    await page.screenshot({ path: "test-results/ai-board.png", fullPage: true })
  } finally {
    mock.stop()
  }
})
