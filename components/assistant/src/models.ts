/**
 * The providers' chat and embedding models, reached only through `host.net.fetch`: https to public
 * addresses, or a model server on the own network that the operator listed for this component in
 * `COMPONENT_PRIVATE_HOSTS` (`assistant=ollama:11434`). Effect's AI clients speak each provider's
 * protocol; this module turns them into promises and async streams for the rest of the component.
 */
import * as AnthropicClient from "@effect/ai-anthropic/AnthropicClient"
import * as AnthropicLanguageModel from "@effect/ai-anthropic/AnthropicLanguageModel"
import * as CompatClient from "@effect/ai-openai-compat/OpenAiClient"
import * as CompatEmbeddingModel from "@effect/ai-openai-compat/OpenAiEmbeddingModel"
import * as CompatLanguageModel from "@effect/ai-openai-compat/OpenAiLanguageModel"
import * as OpenAiClient from "@effect/ai-openai/OpenAiClient"
import * as OpenAiEmbeddingModel from "@effect/ai-openai/OpenAiEmbeddingModel"
import * as OpenAiLanguageModel from "@effect/ai-openai/OpenAiLanguageModel"
import * as OpenRouterClient from "@effect/ai-openrouter/OpenRouterClient"
import * as OpenRouterLanguageModel from "@effect/ai-openrouter/OpenRouterLanguageModel"
import type { ServerHost } from "@audit/component-sdk/server"
import { Effect, Layer, Redacted, Stream } from "effect"
import * as EmbeddingModel from "effect/ai/EmbeddingModel"
import * as LanguageModel from "effect/ai/LanguageModel"
import type * as Prompt from "effect/ai/Prompt"
import * as Tool from "effect/ai/Tool"
import * as Toolkit from "effect/ai/Toolkit"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import type { ProviderConfig } from "./config.ts"

const OPENROUTER_REFERRER = "https://github.com/audit"

/** A model call that cannot be made or failed; its message is safe to show. */
export class ModelUnavailable extends Error {}

/** How a failure to reach the provider at all begins; the browser tells it apart by it. */
export const UNREACHABLE = "The assistant cannot reach its provider"

const fieldOf = (value: unknown, field: string): unknown =>
  typeof value === "object" && value !== null && field in value
    ? (Reflect.get(value, field) as unknown)
    : undefined

/**
 * What went wrong with a model call, safe to show and to store: for a provider's refusal its kind
 * and HTTP status, never the body it answered (which may echo the key, the prompt or internals).
 */
const failureMessage = (error: unknown): string => {
  const reason = fieldOf(error, "reason")
  if (fieldOf(error, "_tag") === "AiError" && reason !== undefined) {
    const tag = String(fieldOf(reason, "_tag") ?? "AiError")
    if (tag === "NetworkError") {
      // The deepest cause says why: the server's address policy, or the connection itself.
      let cause: unknown = fieldOf(reason, "cause")
      let why: unknown
      for (let depth = 0; depth < 6 && cause !== undefined; depth += 1) {
        why = fieldOf(cause, "message") ?? why
        cause = fieldOf(cause, "cause") ?? fieldOf(fieldOf(cause, "reason"), "cause")
      }
      return typeof why === "string" && why !== ""
        ? `${UNREACHABLE}: ${why.slice(0, 300)}`
        : UNREACHABLE
    }
    const kind = fieldOf(reason, "kind")
    const status = fieldOf(fieldOf(fieldOf(reason, "http"), "response"), "status")
    return `The provider refused the call: ${tag}${typeof kind === "string" ? ` (${kind})` : ""}${typeof status === "number" ? `, HTTP ${status}` : ""}`
  }
  const message = fieldOf(error, "message")
  return message === undefined ? "The model call failed" : String(message).slice(0, 500)
}

/** A tool the model may call, as it is told about it. */
export interface ModelTool {
  readonly name: string
  readonly description: string
  readonly input: Readonly<Record<string, unknown>>
}

export type ModelMessage = Prompt.MessageEncoded

/** What a streamed model step yields. */
export type ModelPart =
  | { readonly type: "text"; readonly delta: string }
  | {
      readonly type: "tool-call"
      readonly id: string
      readonly name: string
      readonly params: unknown
    }
  | { readonly type: "usage"; readonly inputTokens: number; readonly outputTokens: number }

export interface Models {
  /** One model step, streamed; it stops reaching the provider when `signal` aborts. */
  readonly stream: (
    config: ProviderConfig,
    request: {
      readonly messages: ReadonlyArray<ModelMessage>
      readonly tools: ReadonlyArray<ModelTool>
      readonly signal: AbortSignal
    },
  ) => AsyncIterable<ModelPart>
  /** One answer, whole: to a prompt, or to messages (a system prompt and the text). */
  readonly generate: (
    config: ProviderConfig,
    prompt: string | ReadonlyArray<ModelMessage>,
  ) => Promise<{
    readonly text: string
    readonly inputTokens: number
    readonly outputTokens: number
  }>
  readonly embed: (
    config: ProviderConfig,
    texts: ReadonlyArray<string>,
  ) => Promise<{
    readonly vectors: ReadonlyArray<ReadonlyArray<number>>
    readonly inputTokens: number
  }>
}

const apiKeyOption = (config: ProviderConfig) =>
  config.apiKey === null ? {} : { apiKey: Redacted.make(config.apiKey) }

const baseUrlOption = (config: ProviderConfig) =>
  config.baseUrl === null ? {} : { apiUrl: config.baseUrl }

/** Model answers are long and slow; the host's limits apply above these. */
const CALL_TIMEOUT_MS = 5 * 60 * 1000
const MAX_ANSWER_BYTES = 50 * 1024 * 1024

const tokensOf = (value: unknown): number => {
  if (typeof value === "number") return value
  if (typeof value === "object" && value !== null && "total" in value) {
    return typeof value.total === "number" ? value.total : 0
  }
  return 0
}

export const createModels = (host: ServerHost): Models => {
  /** Every request goes through the host's policed fetch, with the component's limits. */
  const fetchThroughHost = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    return host.net.fetch(url, {
      ...(init?.method === undefined ? {} : { method: init.method }),
      ...(init?.headers === undefined ? {} : { headers: init.headers }),
      ...(init?.body === undefined || init.body === null ? {} : { body: init.body }),
      ...(init?.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
      timeoutMs: CALL_TIMEOUT_MS,
      maxBytes: MAX_ANSWER_BYTES,
    })
  }) as typeof globalThis.fetch

  const http = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchThroughHost)),
  )

  const languageModel = (config: ProviderConfig) => {
    switch (config.kind) {
      case "openai":
        return OpenAiLanguageModel.layer({ model: config.chatModel }).pipe(
          Layer.provide(OpenAiClient.layer({ ...apiKeyOption(config), ...baseUrlOption(config) })),
        )
      case "anthropic":
        return AnthropicLanguageModel.layer({ model: config.chatModel }).pipe(
          Layer.provide(
            AnthropicClient.layer({ ...apiKeyOption(config), ...baseUrlOption(config) }),
          ),
        )
      case "openrouter":
        return OpenRouterLanguageModel.layer({ model: config.chatModel }).pipe(
          Layer.provide(
            OpenRouterClient.layer({
              ...apiKeyOption(config),
              ...baseUrlOption(config),
              siteReferrer: OPENROUTER_REFERRER,
            }),
          ),
        )
      case "google":
      case "openai_compatible":
        return CompatLanguageModel.layer({ model: config.chatModel }).pipe(
          Layer.provide(CompatClient.layer({ ...apiKeyOption(config), ...baseUrlOption(config) })),
        )
    }
  }

  const embeddingModel = (config: ProviderConfig) => {
    if (config.embeddingModel === null || config.embeddingDimensions === null) {
      throw new ModelUnavailable("No embedding model is configured")
    }
    const options = {
      model: config.embeddingModel,
      config: { dimensions: config.embeddingDimensions },
    }
    switch (config.kind) {
      case "openai":
        return OpenAiEmbeddingModel.layer(options).pipe(
          Layer.provide(OpenAiClient.layer({ ...apiKeyOption(config), ...baseUrlOption(config) })),
        )
      case "google":
      case "openai_compatible":
        return CompatEmbeddingModel.layer(options).pipe(
          Layer.provide(CompatClient.layer({ ...apiKeyOption(config), ...baseUrlOption(config) })),
        )
      case "anthropic":
      case "openrouter":
        throw new ModelUnavailable(`${config.kind} has no embedding endpoint`)
    }
  }

  const failure = (error: unknown) => new ModelUnavailable(failureMessage(error))

  const stream: Models["stream"] = (config, request) => {
    const toolkit = Toolkit.make(
      ...request.tools.map((tool) =>
        Tool.dynamic(tool.name, { description: tool.description, parameters: tool.input }),
      ),
    )
    const parts = LanguageModel.streamText({
      prompt: request.messages as Array<ModelMessage>,
      toolkit,
      disableToolCallResolution: true,
      toolCallValidation: "deferred",
    }).pipe(
      Stream.flatMap((part): Stream.Stream<ModelPart> => {
        if (part.type === "text-delta") return Stream.succeed({ type: "text", delta: part.delta })
        if (part.type === "tool-call") {
          return Stream.succeed({
            type: "tool-call",
            id: part.id,
            name: part.name,
            params: part.params,
          })
        }
        if (part.type === "finish") {
          return Stream.succeed({
            type: "usage",
            inputTokens: tokensOf(part.usage.inputTokens),
            outputTokens: tokensOf(part.usage.outputTokens),
          })
        }
        return Stream.empty
      }),
      Stream.provide(languageModel(config).pipe(Layer.provide(http))),
      Stream.mapError(failure),
    )
    return Stream.toAsyncIterable(parts.pipe(Stream.interruptWhen(abortOf(request.signal))))
  }

  const generate: Models["generate"] = (config, prompt) =>
    Effect.runPromise(
      LanguageModel.generateText({
        prompt: typeof prompt === "string" ? prompt : [...prompt],
      }).pipe(
        Effect.map((response) => ({
          text: response.text,
          inputTokens: tokensOf(response.usage.inputTokens),
          outputTokens: tokensOf(response.usage.outputTokens),
        })),
        Effect.provide(languageModel(config).pipe(Layer.provide(http))),
        Effect.mapError(failure),
      ),
    )

  const embed: Models["embed"] = (config, texts) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const model = yield* EmbeddingModel.EmbeddingModel
        const response = yield* model.embedMany(texts)
        return {
          vectors: response.embeddings.map((item) => item.vector),
          inputTokens: response.usage?.inputTokens ?? 0,
        }
      }).pipe(
        Effect.provide(embeddingModel(config).pipe(Layer.provide(http))),
        Effect.mapError(failure),
      ),
    )

  return { stream, generate, embed }
}

/** Completes when `signal` aborts: the stream stops pulling, and the provider call with it. */
const abortOf = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) return resume(Effect.void)
    const onAbort = () => resume(Effect.void)
    signal.addEventListener("abort", onAbort, { once: true })
    return Effect.sync(() => signal.removeEventListener("abort", onAbort))
  })
