/**
 * A tiny OpenAI-compatible server for the e2e suite. The assistant's first chat turn calls
 * `create_task` with arguments taken from the script; the turn after a tool result answers with
 * text. `POST /__script` sets the script (the spec calls it before chatting), `GET /__prompts`
 * lists the system prompts it was sent and `GET /__requests` counts what reached its API.
 * Speaks just enough of `POST /v1/chat/completions` (streamed and not), `POST /v1/embeddings`
 * and `GET /v1/models`.
 */

interface Script {
  readonly boardId: string
  readonly title: string
  readonly description?: string
  readonly reply: string
  /** Answer with `reply` at once instead of calling the tool first. */
  readonly noTool?: boolean
  /** The tool the first turn calls: `create_task` unless named. */
  readonly tool?: string
  /** Its arguments as given, instead of filled from its schema. */
  readonly args?: Readonly<Record<string, unknown>>
  /** Milliseconds between the streamed pieces of a reply, so a spec can act while it streams. */
  readonly pauseMs?: number
  /** Refuse chat requests with this HTTP status, as a provider that rejects the key would. */
  readonly refuse?: number
  /** Answer `GET /v1/models` with 404, as a server without a list. */
  readonly noList?: boolean
}

interface ChatMessage {
  readonly role: string
  readonly content?: unknown
}

interface ToolDefinition {
  readonly function: { readonly name: string; readonly parameters?: JsonSchema }
}

interface JsonSchema {
  readonly type?: string
  readonly properties?: Record<string, JsonSchema>
  readonly required?: ReadonlyArray<string>
}

interface ChatRequest {
  readonly model: string
  readonly stream?: boolean
  readonly messages: ReadonlyArray<ChatMessage>
  readonly tools?: ReadonlyArray<ToolDefinition>
}

interface EmbeddingRequest {
  readonly model: string
  readonly input: string | ReadonlyArray<string>
  readonly dimensions?: number
}

const MODELS = ["mock-chat", "mock-chat-large", "mock-embed"]
const DEFAULT_DIMENSIONS = 8
const TOOL_NAME = "create_task"

const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }

const defaultScript: Script = { boardId: "", title: "Untitled", reply: "Done." }

/** Fills the create_task arguments from its tool schema: script values where names match. */
const toolArguments = (schema: JsonSchema | undefined, script: Script): Record<string, unknown> => {
  const args: Record<string, unknown> = {}
  for (const [name, property] of Object.entries(schema?.properties ?? {})) {
    if (name === "boardId") args[name] = script.boardId
    else if (name === "title") args[name] = script.title
    else if (name === "description") {
      if (script.description !== undefined) args[name] = script.description
    } else if (property.type === "string") args[name] = ""
    else if (property.type === "number" || property.type === "integer") args[name] = 0
    else if (property.type === "array") args[name] = []
    else args[name] = null
  }
  return args
}

const completionId = () => `chatcmpl-mock-${crypto.randomUUID()}`

/** Turns one request into the reply: a create_task call, or final text after a tool result. */
const planReply = (request: ChatRequest, script: Script) => {
  const last = request.messages.at(-1)
  if (last?.role === "tool" || script.noTool === true) return { text: script.reply, toolCall: null }
  const name = script.tool ?? TOOL_NAME
  const tool = request.tools?.find((candidate) => candidate.function.name === name)
  if (tool === undefined) return { text: script.reply, toolCall: null }
  return {
    text: null,
    toolCall: {
      id: `call_${crypto.randomUUID().slice(0, 8)}`,
      name,
      arguments: JSON.stringify(script.args ?? toolArguments(tool.function.parameters, script)),
    },
  }
}

const sse = (chunks: ReadonlyArray<unknown>, pauseMs = 0) => {
  const events = [
    ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
    "data: [DONE]\n\n",
  ]
  if (pauseMs === 0)
    return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } })
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = events.shift()
      if (next === undefined) return controller.close()
      controller.enqueue(encoder.encode(next))
      await Bun.sleep(pauseMs)
    },
  })
  return new Response(body, { headers: { "content-type": "text/event-stream" } })
}

const streamChat = (request: ChatRequest, script: Script): Response => {
  const id = completionId()
  const created = Math.floor(Date.now() / 1000)
  const base = { id, object: "chat.completion.chunk", created, model: request.model }
  const chunks: Array<unknown> = []
  const plan = planReply(request, script)
  if (plan.toolCall !== null) {
    chunks.push({
      ...base,
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: plan.toolCall.id,
                type: "function",
                function: { name: plan.toolCall.name, arguments: "" },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    })
    chunks.push({
      ...base,
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: 0, function: { arguments: plan.toolCall.arguments } }] },
          finish_reason: null,
        },
      ],
    })
    chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })
  } else {
    chunks.push({
      ...base,
      choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
    })
    for (const piece of plan.text?.match(/\S+\s*/g) ?? []) {
      chunks.push({
        ...base,
        choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
      })
    }
    chunks.push({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
  }
  chunks.push({ ...base, choices: [], usage })
  return sse(chunks, script.pauseMs)
}

const completeChat = (request: ChatRequest, script: Script): Response => {
  const plan = planReply(request, script)
  const message =
    plan.toolCall === null
      ? { role: "assistant", content: plan.text }
      : {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: plan.toolCall.id,
              type: "function",
              function: { name: plan.toolCall.name, arguments: plan.toolCall.arguments },
            },
          ],
        }
  return Response.json({
    id: completionId(),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: request.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: plan.toolCall === null ? "stop" : "tool_calls",
      },
    ],
    usage,
  })
}

/** A deterministic unit vector per input, so the same text always embeds the same way. */
const embed = (text: string, dimensions: number): Array<number> => {
  const vector = Array.from({ length: dimensions }, (_, index) => {
    let hash = index + 1
    for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003
    return (hash % 1000) / 1000
  })
  const norm = Math.hypot(...vector) || 1
  return vector.map((value) => value / norm)
}

const embeddings = (request: EmbeddingRequest): Response => {
  const inputs = typeof request.input === "string" ? [request.input] : request.input
  const dimensions = request.dimensions ?? DEFAULT_DIMENSIONS
  return Response.json({
    object: "list",
    model: request.model,
    data: inputs.map((text, index) => ({
      object: "embedding",
      index,
      embedding: embed(text, dimensions),
    })),
    usage: { prompt_tokens: inputs.length, total_tokens: inputs.length },
  })
}

/**
 * Starts the mock on the loopback port the server lists for the assistant (`E2E_MODEL_PORT`, set
 * by `bun run e2e`), else a free one. `stop()` shuts it down.
 */
export const startMockOpenAi = () => {
  let script: Script = defaultScript
  /** The system prompt of every chat request, oldest first (`GET /__prompts`). */
  const prompts: Array<string> = []
  /** How many requests reached the provider's API (`GET /__requests`). */
  let requests = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env["E2E_MODEL_PORT"] ?? 0),
    async fetch(req) {
      const { pathname } = new URL(req.url)
      if (req.method === "GET" && pathname === "/__prompts") return Response.json(prompts)
      if (req.method === "GET" && pathname === "/__requests") return Response.json(requests)
      if (pathname.startsWith("/v1/")) requests += 1
      if (req.method === "POST" && pathname === "/__script") {
        script = { ...defaultScript, ...((await req.json()) as Partial<Script>) }
        return Response.json(script)
      }
      if (req.method === "POST" && pathname === "/v1/chat/completions") {
        const request = (await req.json()) as ChatRequest
        const system = request.messages.find((message) => message.role === "system")
        prompts.push(
          typeof system?.content === "string"
            ? system.content
            : JSON.stringify(system?.content ?? ""),
        )
        if (script.refuse !== undefined)
          return Response.json(
            { error: { message: "Refused by the mock", type: "invalid_request_error" } },
            { status: script.refuse },
          )
        return request.stream === true ? streamChat(request, script) : completeChat(request, script)
      }
      if (req.method === "POST" && pathname === "/v1/embeddings") {
        return embeddings((await req.json()) as EmbeddingRequest)
      }
      if (req.method === "GET" && pathname === "/v1/models" && script.noList !== true) {
        if (script.refuse === 401) return Response.json({ error: {} }, { status: 401 })
        return Response.json({
          object: "list",
          data: MODELS.map((id) => ({ id, object: "model", created: 0, owned_by: "mock" })),
        })
      }
      return Response.json(
        { error: { message: `no route ${req.method} ${pathname}` } },
        { status: 404 },
      )
    },
  })
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  }
}
