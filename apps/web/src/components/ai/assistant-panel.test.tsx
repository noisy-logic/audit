import "../../../test/dom.ts"
import { afterEach, expect, mock, test } from "bun:test"
import { act, cleanup, waitFor } from "@testing-library/react"
import type { AiChatRpcInput, AiStatus } from "@audit/domain/ai/schema"
import { serveApi } from "../../../test/api.ts"
import { renderWithProviders } from "../../../test/render.tsx"

interface FakeStream {
  readonly input: AiChatRpcInput
  stopped: boolean
}

const streams: Array<FakeStream> = []
// Loaded before the mock below so it can keep the real queries and keys.
const actual = await import("../../lib/ai.ts")
// Turns stream until stopped, as a long answer does.
void mock.module("../../lib/ai.ts", () => ({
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
