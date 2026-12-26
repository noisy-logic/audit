import "../../../test/dom.ts"
import { afterEach, expect, mock, test } from "bun:test"
import { act, cleanup, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { AiChatRpcInput, AiStatus } from "@audit/domain/ai/schema"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"

interface FakeStream {
  readonly input: AiChatRpcInput
  stopped: boolean
}

const streams: Array<FakeStream> = []
// Loaded before the mock below so it can keep the real queries and keys.
const actual = await import("@audit/web-core/ai")
// Turns stream until stopped, as a long answer does.
void mock.module("@audit/web-core/ai", () => ({
  ...actual,
  streamAiChat: (input: AiChatRpcInput) => {
    const stream: FakeStream = { input, stopped: false }
    streams.push(stream)
    return {
      stop: () => {
        stream.stopped = true
      },
    }
  },
}))

// Dynamic: the Lingui macro mock in test/dom.ts must be installed before the import graph loads.
const { AssistantDock, AssistantPanel } = await import("./assistant-panel.tsx")
const { askAssistant, setAssistantOpen } = await import("./ai-store.ts")

const STATUS: AiStatus = {
  enabled: true,
  allowed: true,
  features: {
    assistant: true,
    semantic_search: true,
    summaries: true,
    doc_upkeep: true,
    editor: true,
    chat: true,
    board: true,
    calendar: true,
  },
  monthlyTokenBudget: null,
  usedTokens: 0,
  hasProvider: true,
  generativeUi: true,
  generativeUiWorkspace: true,
}

afterEach(() => {
  cleanup()
  setAssistantOpen(false)
})

test("with AI off, the docked panel's heading holds focus and Escape closes it", async () => {
  serveApi(({ url }) =>
    url.pathname === "/api/ai/status"
      ? Response.json({ ...STATUS, enabled: false })
      : url.pathname === "/api/ai/conversations"
        ? Response.json([])
        : undefined,
  )
  setAssistantOpen(true)
  await renderWithProviders(<AssistantDock />)
  const page = within(document.body)
  expect(await page.findByText("AI is turned off for this workspace.")).toBeDefined()
  expect(page.getByText("The assistant is unavailable")).toBeDefined()
  expect(page.queryByText("Ask the assistant")).toBeNull()
  await waitFor(() =>
    expect(document.activeElement).toBe(page.getByRole("heading", { name: "Assistant" })),
  )
  await userEvent.keyboard("{Escape}")
  await waitFor(() => expect(page.queryByRole("complementary", { name: "Assistant" })).toBeNull())
})

test("a question asked while a turn streams stops that turn and is sent", async () => {
  let created = 0
  serveApi(({ method, url }) => {
    if (method === "POST" && url.pathname === "/api/ai/conversations") {
      created++
      return Response.json({
        id: `00000000-0000-4000-8000-00000000000${created}`,
        title: "",
        contextEntityId: null,
        updatedAt: new Date().toISOString(),
      })
    }
    return undefined
  })
  setAssistantOpen(true)
  await renderWithProviders(
    <>
      <AssistantDock />
      <AssistantPanel />
    </>,
    {
      seed: (queryClient) => {
        queryClient.setQueryData(actual.aiKeys.status, STATUS)
        queryClient.setQueryData(actual.aiKeys.conversations, [])
      },
    },
  )
  act(() => askAssistant("Summarise the roadmap"))
  await waitFor(() => expect(streams).toHaveLength(1))
  act(() => askAssistant("And the risks?"))
  await waitFor(() => expect(streams).toHaveLength(2))
  expect(streams[0]!.stopped).toBe(true)
  expect(streams[1]!.input.text).toBe("And the risks?")
  expect(streams[1]!.stopped).toBe(false)
})
