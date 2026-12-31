/**
 * Connecting a provider: a key is all an admin gives. Its models are read from the provider's own
 * list, a chat model is chosen among them unless one was named, and it is tried the way a
 * conversation calls it (streamed, with the tools on offer), so "works" means that chatting works.
 * The first provider that works becomes the default one and turns AI on.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { type Access, estimateTokens } from "./access.ts"
import {
  type Config,
  KIND_NAMES,
  privateRefusal,
  type ProviderConfig,
  type ProviderInput,
  type ProviderKind,
  type ProviderPatch,
  type ProviderView,
} from "./config.ts"
import { messageOf, notFound, Refused } from "./http.ts"
import { type ModelInfo, type Models, ModelUnavailable } from "./models.ts"
import type { Toolbox } from "./toolbox.ts"

/** Models tried, best first, before a provider is said not to work. */
const MAX_TRIES = 3
const TRY_TIMEOUT_MS = 60_000

/** How a test ended, as the admin's page reads it. */
export interface ConnectionTest {
  readonly ok: boolean
  /** The model's answer, or why it does not work. */
  readonly message: string
  readonly latencyMs: number
}

interface Outcome extends ConnectionTest {
  readonly chatModel: string
  /** `null` when the provider gave no list. */
  readonly models: ReadonlyArray<ModelInfo> | null
  /** What only the admin can put right, said in the form instead of saved. */
  readonly needs: "key" | "model" | null
}

export interface Connect {
  readonly add: (userId: string, input: typeof ProviderInput.Type) => Promise<ProviderView>
  readonly change: (
    userId: string,
    providerId: string,
    patch: typeof ProviderPatch.Type,
  ) => Promise<ProviderView>
  /** Reads the models again and tries the chosen one. */
  readonly test: (userId: string, providerId: string) => Promise<ConnectionTest>
}

/**
 * The chat models to try, the likeliest first: a provider's current general model, neither its
 * smallest nor its dearest. What a provider lists first leads where its names say nothing.
 */
export const suggestedModels = (
  kind: ProviderKind,
  models: ReadonlyArray<ModelInfo>,
): ReadonlyArray<string> => {
  const ids = models.filter((model) => model.use === "chat").map((model) => model.id)
  const preferred: ReadonlyArray<RegExp> =
    kind === "anthropic"
      ? [/sonnet/, /opus/]
      : kind === "openai"
        ? [/^gpt-[\d.]+$/, /^gpt-[\d.]+-mini$/]
        : kind === "google"
          ? [/^gemini-flash-latest$/, /flash(?!.*(lite|preview))/, /^gemini-(?!.*preview)/]
          : []
  const rank = (id: string) => {
    const at = preferred.findIndex((pattern) => pattern.test(id))
    return at === -1 ? preferred.length : at
  }
  return ids.toSorted((a, b) => rank(a) - rank(b))
}

export const createConnect = (deps: {
  readonly host: ServerHost
  readonly config: Config
  readonly access: Access
  readonly models: Models
  readonly toolbox: Toolbox
}): Connect => {
  const { host, config, access, models, toolbox } = deps

  /** One question to `provider`'s model, as a conversation asks it; its answer. */
  const ask = async (userId: string, provider: ProviderConfig) => {
    const tools = (await toolbox.list()).map((tool) => ({
      name: tool.fullName,
      description: tool.description,
      input: tool.input,
    }))
    const usage = await access.reserve({
      userId,
      providerId: provider.id,
      feature: "connection_test",
      model: provider.chatModel,
      estimate: estimateTokens(JSON.stringify(tools)),
    })
    let answer = ""
    let used = { inputTokens: 0, outputTokens: 0 }
    const signal = AbortSignal.timeout(TRY_TIMEOUT_MS)
    try {
      for await (const part of models.stream(provider, {
        messages: [{ role: "user", content: "Reply with the single word OK." }],
        tools,
        signal,
      })) {
        if (part.type === "text") answer += part.delta
        else if (part.type === "usage") used = part
      }
    } finally {
      await usage.settle(used)
    }
    if (signal.aborted) throw new ModelUnavailable("The model did not answer in time")
    return answer.trim()
  }

  const connect = async (userId: string, provider: ProviderConfig): Promise<Outcome> => {
    const failed = (
      message: string,
      list: Outcome["models"] = null,
      needs: Outcome["needs"] = null,
    ): Outcome => ({
      ok: false,
      message,
      latencyMs: 0,
      chatModel: provider.chatModel,
      models: list,
      needs,
    })
    const refusal = await privateRefusal(host.net, provider.baseUrl ?? "")
    if (refusal !== null) return failed(refusal)
    let list: ReadonlyArray<ModelInfo> | null
    try {
      list = await models.list(provider)
    } catch (error) {
      return failed(messageOf(error), null, refusesKey(error) ? "key" : null)
    }
    const candidates =
      provider.chatModel === ""
        ? suggestedModels(provider.kind, list ?? []).slice(0, MAX_TRIES)
        : [provider.chatModel]
    if (candidates.length === 0) {
      return failed("The provider lists no chat model: name the one to use", list, "model")
    }
    let last = failed("")
    for (const chatModel of candidates) {
      const started = performance.now()
      try {
        const answer = await ask(userId, { ...provider, chatModel })
        return {
          ok: true,
          message: answer.slice(0, 200) || "Connected",
          latencyMs: Math.round(performance.now() - started),
          chatModel,
          models: list,
          needs: null,
        }
      } catch (error) {
        if (error instanceof Refused) throw error
        if (refusesKey(error)) return failed(messageOf(error), list, "key")
        const unknown = list !== null && !list.some((model) => model.id === chatModel)
        last = failed(
          unknown ? `The provider has no model called ${chatModel}` : messageOf(error),
          list,
        )
      }
    }
    return last
  }

  /** Keeps how it went, and makes the first provider that works the one that answers. */
  const settle = async (providerId: string, outcome: Outcome) => {
    await config.recordTest(providerId, {
      ok: outcome.ok,
      error: outcome.ok ? null : outcome.message,
      chatModel: outcome.chatModel,
      ...(outcome.models === null ? {} : { models: outcome.models }),
    })
    if (!outcome.ok) return
    const settings = await config.settings()
    if (settings.defaultProviderId !== null) return
    await config.saveSettings({ ...settings, enabled: true, defaultProviderId: providerId })
  }

  /** The admin's to put right: a key the provider does not take, a model it does not list. */
  const refuse = (outcome: Outcome) => {
    if (outcome.needs === "key")
      throw new Refused(400, "key_refused", "The provider did not accept this key")
    if (outcome.needs === "model") throw new Refused(400, "model_needed", outcome.message)
  }

  /** The provider's own name, numbered when the workspace has one of that name. */
  const freeName = async (kind: ProviderKind) => {
    const taken = new Set((await config.providers()).map((provider) => provider.name))
    const base = KIND_NAMES[kind]
    let name = base
    for (let next = 2; taken.has(name); next += 1) name = `${base} ${next}`
    return name
  }

  /** How long the embedding model's vectors are, asked of the model itself; 0 without one. */
  const measured = async (userId: string, provider: ProviderConfig): Promise<number> => {
    if (provider.embeddingModel === null) return 0
    const usage = await access.reserve({
      userId,
      providerId: provider.id,
      feature: "connection_test",
      model: provider.embeddingModel,
      estimate: 1,
    })
    try {
      const { vectors } = await models.embed({ ...provider, embeddingDimensions: null }, ["OK"])
      return vectors[0]?.length ?? 0
    } catch (error) {
      throw new Refused(400, "embedding_refused", messageOf(error))
    } finally {
      await usage.settle({ inputTokens: 1, outputTokens: 0 })
    }
  }

  const configOf = async (providerId: string) => {
    const provider = await config.providerConfig(providerId)
    if (provider === null) throw notFound()
    return provider
  }

  const viewOf = async (providerId: string) => {
    const view = (await config.providers()).find((provider) => provider.id === providerId)
    if (view === undefined) throw notFound()
    return view
  }

  return {
    add: async (userId, input) => {
      const { id } = await config.createProvider({
        ...input,
        name: input.name ?? (await freeName(input.kind)),
      })
      try {
        const outcome = await connect(userId, await configOf(id))
        refuse(outcome)
        // With its model named it is kept, marked as failing: whoever set it up knows what to expect.
        if (!outcome.ok && input.chatModel === undefined)
          throw new Refused(400, "not_connected", outcome.message)
        await settle(id, outcome)
        const saved = await configOf(id)
        if (outcome.ok && saved.embeddingModel !== null && saved.embeddingDimensions === null)
          await config.updateProvider(id, { embeddingDimensions: await measured(userId, saved) })
      } catch (error) {
        await config.deleteProvider(id)
        throw error
      }
      return viewOf(id)
    },
    change: async (userId, providerId, patch) => {
      const current = await configOf(providerId)
      const next = await config.patched(providerId, patch)
      const called =
        next.apiKey !== current.apiKey ||
        next.baseUrl !== current.baseUrl ||
        next.chatModel !== current.chatModel
      // Tried before it is stored: a key the provider refuses never takes a working one's place.
      const outcome = called ? await connect(userId, next) : null
      if (outcome !== null) refuse(outcome)
      const embeds =
        patch.embeddingDimensions === undefined &&
        (next.embeddingModel !== current.embeddingModel || next.embeddingDimensions === null)
      await config.updateProvider(providerId, {
        ...patch,
        ...(embeds ? { embeddingDimensions: await measured(userId, next) } : {}),
      })
      if (outcome !== null) await settle(providerId, outcome)
      return viewOf(providerId)
    },
    test: async (userId, providerId) => {
      const outcome = await connect(userId, await configOf(providerId))
      await settle(providerId, outcome)
      return { ok: outcome.ok, message: outcome.message, latencyMs: outcome.latencyMs }
    },
  }
}

const refusesKey = (error: unknown) => error instanceof ModelUnavailable && error.key
