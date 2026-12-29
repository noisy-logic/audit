/**
 * A small OpenAI-compatible provider for the upgrade fixture. It answers only requests that carry
 * the fixture's API key, so a provider test that succeeds after an upgrade proves the sealed key
 * still opens. A chat turn offered the scripted tool calls it with the scripted arguments; the
 * turn after a tool result, or any turn without that tool, answers with text. Speaks just enough
 * of `POST /v1/chat/completions` (streamed and not), `POST /v1/embeddings` and `GET /v1/models`.
 */
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** The key the fixture's provider was created with. */
export const MOCK_API_KEY = "sk-upgrade-fixture-Qm7Zt2Lw"
export const MOCK_CHAT_MODEL = "mock-chat"
export const MOCK_EMBEDDING_MODEL = "mock-embed"
/** What v2.1.0's `embeddings.vector` column holds. */
export const MOCK_DIMENSIONS = 1536

/** The tool call the next chat turns make. */
export interface ToolScript {
  readonly tool: string
  readonly arguments: Record<string, unknown>
}

interface ToolDefinition {
  readonly function: { readonly name: string }
}

interface ChatRequest {
  readonly model: string
  readonly stream?: boolean
  readonly messages: ReadonlyArray<{ readonly role: string }>
  readonly tools?: ReadonlyArray<ToolDefinition>
}

interface EmbeddingRequest {
  readonly model: string
  readonly input: string | ReadonlyArray<string>
  readonly dimensions?: number
}

const REPLY = "Done."
const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }

const plan = (request: ChatRequest, script: ToolScript | null) => {
  if (script === null || request.messages.at(-1)?.role === "tool") return null
  if (!request.tools?.some((candidate) => candidate.function.name === script.tool)) return null
  return {
    id: `call_${crypto.randomUUID().slice(0, 8)}`,
    name: script.tool,
    arguments: JSON.stringify(script.arguments),
  }
}

const streamChat = (request: ChatRequest, script: ToolScript | null) => {
  const base = {
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: request.model,
  }
  const call = plan(request, script)
  const choice = (delta: unknown, finish: string | null) => ({
    ...base,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })
  const chunks =
    call === null
      ? [
          choice({ role: "assistant", content: REPLY }, null),
          choice({}, "stop"),
          { ...base, choices: [], usage },
        ]
      : [
          choice(
            {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: call.id,
                  type: "function",
                  function: { name: call.name, arguments: call.arguments },
                },
              ],
            },
            null,
          ),
          choice({}, "tool_calls"),
          { ...base, choices: [], usage },
        ]
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")
  return new Response(`${body}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  })
}

const completeChat = (request: ChatRequest, script: ToolScript | null) => {
  const call = plan(request, script)
  return Response.json({
    id: `chatcmpl-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: request.model,
    choices: [
      {
        index: 0,
        message:
          call === null
            ? { role: "assistant", content: REPLY }
            : {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: call.id,
                    type: "function",
                    function: { name: call.name, arguments: call.arguments },
                  },
                ],
              },
        finish_reason: call === null ? "stop" : "tool_calls",
      },
    ],
    usage,
  })
}

/** A unit vector derived from the text: the same text always embeds the same way. */
const embed = (text: string, dimensions: number) => {
  const vector = Array.from({ length: dimensions }, (_, index) => {
    let hash = index + 1
    for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003
    return (hash % 1000) / 1000
  })
  const norm = Math.hypot(...vector) || 1
  return vector.map((value) => value / norm)
}

const embeddings = (request: EmbeddingRequest) => {
  const inputs = typeof request.input === "string" ? [request.input] : request.input
  return Response.json({
    object: "list",
    model: request.model,
    data: inputs.map((text, index) => ({
      object: "embedding",
      index,
      embedding: embed(text, request.dimensions ?? MOCK_DIMENSIONS),
    })),
    usage: { prompt_tokens: inputs.length, total_tokens: inputs.length },
  })
}

/**
 * The mock's fixed loopback port. The fixture's provider stores this base URL, and the release
 * asks for the key again when the base URL changes, so the test must answer on the same port.
 */
const MOCK_PORT = 47_821

export interface MockOpenAi {
  /** Base URL to configure on the provider, ending in `/v1`. */
  readonly baseUrl: string
  /** Requests answered, all of which carried the fixture's key. */
  readonly served: () => number
  /** Requests the mock refused because they carried another key than the fixture's. */
  readonly refused: () => number
  /** Requests without any key: a look at whether the address can be reached at all. */
  readonly keyless: () => number
  /** The next chat turns offered this tool call it; `null` answers with text. */
  readonly script: (next: ToolScript | null) => void
  /** Stops the mock and lets the next run on this machine have the port. */
  readonly stop: () => Promise<void>
}

/** `/tmp` itself where it exists: runs that set their own `TMPDIR` must still meet on one file. */
const LOCK_FILE = join(existsSync("/tmp") ? "/tmp" : tmpdir(), "audit-upgrade-mock-openai.lock")
const LOCK_TIMEOUT_SECONDS = 15 * 60

/**
 * Holds an exclusive lock on a file in the temporary directory while the port is in use, so the
 * upgrade test and the generator of several checkouts on one machine take turns instead of failing
 * on a taken port. `flock` holds it for as long as its `cat` reads our stdin; closing stdin frees
 * it. Without `flock` (no contention expected there) nothing is locked.
 */
const lockPort = async (): Promise<() => Promise<void>> => {
  const flock = Bun.which("flock")
  if (flock === null) return async () => {}
  const holder = Bun.spawn(
    [
      flock,
      "-x",
      "-w",
      String(LOCK_TIMEOUT_SECONDS),
      LOCK_FILE,
      "sh",
      "-c",
      "echo locked; exec cat",
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  )
  const reader = holder.stdout.getReader()
  const locked = reader.read().then((chunk) => !chunk.done)
  const waiting = setTimeout(
    () => console.log(`waiting for port ${MOCK_PORT}: another upgrade run holds ${LOCK_FILE}`),
    1000,
  )
  const acquired = await locked
  clearTimeout(waiting)
  if (!acquired) {
    await holder.exited
    throw new Error(
      `port ${MOCK_PORT} stayed taken for ${LOCK_TIMEOUT_SECONDS / 60} minutes: another upgrade run holds ${LOCK_FILE}`,
    )
  }
  reader.releaseLock()
  return async () => {
    await holder.stdin.end()
    await holder.exited
  }
}

/** Starts the mock on its loopback port, once no other run on this machine uses it. */
export const startMockOpenAi = async (): Promise<MockOpenAi> => {
  const release = await lockPort()
  try {
    return serveMock(release)
  } catch (error) {
    await release()
    throw error
  }
}

const serveMock = (release: () => Promise<void>): MockOpenAi => {
  let script: ToolScript | null = null
  let served = 0
  let refused = 0
  let keyless = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: MOCK_PORT,
    async fetch(req) {
      const key = req.headers.get("authorization")
      if (key !== `Bearer ${MOCK_API_KEY}`) {
        if (key === null) keyless += 1
        else refused += 1
        return Response.json({ error: { message: "invalid api key" } }, { status: 401 })
      }
      served += 1
      const { pathname } = new URL(req.url)
      if (req.method === "POST" && pathname === "/v1/chat/completions") {
        const request = (await req.json()) as ChatRequest
        return request.stream === true ? streamChat(request, script) : completeChat(request, script)
      }
      if (req.method === "POST" && pathname === "/v1/embeddings") {
        return embeddings((await req.json()) as EmbeddingRequest)
      }
      if (req.method === "GET" && pathname === "/v1/models") {
        return Response.json({
          object: "list",
          data: [MOCK_CHAT_MODEL, MOCK_EMBEDDING_MODEL].map((id) => ({
            id,
            object: "model",
            created: 0,
            owned_by: "mock",
          })),
        })
      }
      return Response.json({ error: { message: `no route ${pathname}` } }, { status: 404 })
    },
  })
  return {
    baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
    served: () => served,
    refused: () => refused,
    keyless: () => keyless,
    script: (next) => {
      script = next
    },
    stop: async () => {
      await server.stop(true)
      await release()
    },
  }
}
