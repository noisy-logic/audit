/**
 * A scripted OpenAI-compatible model server: each chat request takes the next reply from the
 * script (text, a call of a tool by name, or a refusal with its status and body), embeddings are
 * deterministic vectors of the words, and every request is kept so a test can read what the model
 * was sent. It answers through the test host's `remote` or as a `Bun.serve` handler. No request
 * ever reaches a real provider.
 */

type Answer =
  | { readonly text: string }
  | { readonly call: { readonly name: string; readonly input: Readonly<Record<string, unknown>> } }

export type Reply = Answer | { readonly refuse: { readonly status: number; readonly body: string } }

export interface ScriptedModel {
  readonly handle: (request: Request) => Promise<Response>
  /** Replies still to give, in order; an empty script answers "OK". */
  readonly script: Array<Reply>
  /** Each chat request's body as the model received it, as text. */
  readonly prompts: Array<string>
  /** The `authorization` header of each request. */
  readonly authorizations: Array<string | null>
  /** The models `GET /models` lists; `null` for a server without a list. */
  models: ReadonlyArray<string> | null
  /** The one key it takes; any while `null`. */
  key: string | null
}

const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }

/** A unit vector from the text's words, so texts that share words lie close. */
export const wordVector = (text: string, dimensions: number): Array<number> => {
  const vector = Array.from({ length: dimensions }, () => 0)
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    let hash = 7
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 1_000_003
    vector[hash % dimensions]! += 1
  }
  const norm = Math.hypot(...vector) || 1
  return vector.map((value) => value / norm)
}

const sse = (chunks: ReadonlyArray<unknown>) =>
  new Response(
    `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  )

const streamed = (model: string, reply: Answer) => {
  const base = { id: "chatcmpl-test", object: "chat.completion.chunk", created: 0, model }
  const choice = (delta: unknown, finish: string | null) => ({
    ...base,
    choices: [{ index: 0, delta, finish_reason: finish }],
  })
  const chunks: Array<unknown> =
    "call" in reply
      ? [
          choice(
            {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call_${crypto.randomUUID().slice(0, 8)}`,
                  type: "function",
                  function: { name: reply.call.name, arguments: JSON.stringify(reply.call.input) },
                },
              ],
            },
            null,
          ),
          choice({}, "tool_calls"),
        ]
      : [choice({ role: "assistant", content: reply.text }, null), choice({}, "stop")]
  return sse([...chunks, { ...base, choices: [], usage }])
}

export const scriptedModel = (): ScriptedModel => {
  const script: Array<Reply> = []
  const prompts: Array<string> = []
  const authorizations: Array<string | null> = []
  const handle = async (request: Request) => {
    authorizations.push(request.headers.get("authorization"))
    const path = new URL(request.url).pathname
    const text = await request.text()
    if (model.key !== null && request.headers.get("authorization") !== `Bearer ${model.key}`)
      return Response.json({ error: { message: "no such key" } }, { status: 401 })
    if (path.endsWith("/models") && model.models !== null)
      return Response.json({ object: "list", data: model.models.map((id) => ({ id })) })
    if (path.endsWith("/chat/completions")) {
      prompts.push(text)
      const body = JSON.parse(text) as {
        model: string
        stream?: boolean
        tools?: ReadonlyArray<{ function: { strict?: boolean; parameters?: object } }>
      }
      // As the providers do: a strict tool must close its schema.
      if (
        body.tools?.some(
          ({ function: tool }) =>
            tool.strict === true && !("additionalProperties" in (tool.parameters ?? {})),
        ) === true
      )
        return Response.json({ error: { message: "strict tool schema" } }, { status: 400 })
      const reply = script.shift() ?? { text: "OK" }
      if ("refuse" in reply) {
        return new Response(reply.refuse.body, {
          status: reply.refuse.status,
          headers: { "content-type": "text/plain" },
        })
      }
      if (body.stream === true) return streamed(body.model, reply)
      return Response.json({
        id: "chatcmpl-test",
        object: "chat.completion",
        created: 0,
        model: body.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "text" in reply ? reply.text : "" },
            finish_reason: "stop",
          },
        ],
        usage,
      })
    }
    if (path.endsWith("/embeddings")) {
      const body = JSON.parse(text) as {
        model: string
        input: string | ReadonlyArray<string>
        dimensions?: number
      }
      const inputs = typeof body.input === "string" ? [body.input] : body.input
      return Response.json({
        object: "list",
        model: body.model,
        data: inputs.map((input, index) => ({
          object: "embedding",
          index,
          embedding: wordVector(input, body.dimensions ?? 8),
        })),
        usage: { prompt_tokens: inputs.length, total_tokens: inputs.length },
      })
    }
    return Response.json({ error: { message: `no route ${path}` } }, { status: 404 })
  }
  const model: ScriptedModel = {
    handle,
    script,
    prompts,
    authorizations,
    models: ["test-chat", "test-embed"],
    key: null,
  }
  return model
}

/** The events of a streamed turn, parsed. */
export const eventsOf = async (response: Response) => {
  const text = await response.text()
  return text
    .split("\n\n")
    .filter((block) => block.startsWith("data: "))
    .map((block) => JSON.parse(block.slice(6)) as Readonly<Record<string, unknown>>)
}
