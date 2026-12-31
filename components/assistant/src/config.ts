/**
 * The workspace's AI configuration: providers (their keys are the component's secrets), the one
 * settings row, each person's preferences, and the answer every AI entry point hangs on: whether
 * there is any AI for this person now.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { Schema } from "effect"
import { invalid, notFound } from "./http.ts"
import type { ModelInfo } from "./models.ts"

export const PROVIDER_KINDS = [
  "openai",
  "anthropic",
  "google",
  "openrouter",
  "openai_compatible",
] as const
export type ProviderKind = (typeof PROVIDER_KINDS)[number]

/** What the workspace can switch on or off, each on its own. */
export const FEATURES = [
  "assistant",
  "semantic_search",
  "summaries",
  "doc_upkeep",
  "editor",
  "chat",
  "board",
] as const
export type Feature = (typeof FEATURES)[number]
export type Features = Readonly<Record<Feature, boolean>>

const ROLES = ["owner", "admin", "member", "guest"] as const

export const KIND_NAMES: Readonly<Record<ProviderKind, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google Gemini",
  openrouter: "OpenRouter",
  openai_compatible: "OpenAI-compatible",
}

/** Google's Gemini endpoint, which speaks the OpenAI-compatible protocol. */
export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"

/** What a call to a provider needs; the key lives only here, never in a view. */
export interface ProviderConfig {
  readonly id: string
  readonly kind: ProviderKind
  readonly apiKey: string | null
  readonly baseUrl: string | null
  readonly chatModel: string
  readonly embeddingModel: string | null
  readonly embeddingDimensions: number | null
}

export interface Settings {
  readonly enabled: boolean
  readonly defaultProviderId: string | null
  readonly embeddingProviderId: string | null
  readonly allowedRoles: ReadonlyArray<(typeof ROLES)[number]>
  readonly monthlyTokenBudget: number | null
  readonly conversationRetentionDays: number
  readonly features: Features
  readonly generativeUi: boolean
}

const allFeatures = (value: boolean): Features =>
  Object.fromEntries(FEATURES.map((feature) => [feature, value])) as Features

export const DEFAULT_SETTINGS: Settings = {
  enabled: false,
  defaultProviderId: null,
  embeddingProviderId: null,
  allowedRoles: ["owner", "admin", "member"],
  monthlyTokenBudget: null,
  conversationRetentionDays: 90,
  features: allFeatures(true),
  generativeUi: true,
}

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))
const Model = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))
const Dimensions = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4000 }))
const BaseUrl = Schema.String.check(Schema.isMaxLength(500))
const ApiKey = Schema.String.check(Schema.isMaxLength(500))

export const ProviderInput = Schema.Struct({
  kind: Schema.Literals(PROVIDER_KINDS),
  /** The provider's own when left out. */
  name: Schema.optionalKey(Name),
  baseUrl: Schema.optionalKey(BaseUrl),
  apiKey: Schema.optionalKey(ApiKey),
  /** Chosen among the provider's models when left out. */
  chatModel: Schema.optionalKey(Model),
  embeddingModel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  embeddingDimensions: Schema.optionalKey(Dimensions),
})

/** A change; `apiKey` replaces the stored key, an empty one removes it. */
export const ProviderPatch = Schema.Struct({
  name: Schema.optionalKey(Name),
  baseUrl: Schema.optionalKey(BaseUrl),
  apiKey: Schema.optionalKey(ApiKey),
  chatModel: Schema.optionalKey(Model),
  embeddingModel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  embeddingDimensions: Schema.optionalKey(Dimensions),
})

export const SettingsInput = Schema.Struct({
  enabled: Schema.Boolean,
  defaultProviderId: Schema.NullOr(Schema.String),
  embeddingProviderId: Schema.NullOr(Schema.String),
  allowedRoles: Schema.Array(Schema.Literals(ROLES)),
  monthlyTokenBudget: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  conversationRetentionDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
  features: Schema.Struct(
    Object.fromEntries(FEATURES.map((feature) => [feature, Schema.Boolean])) as Record<
      Feature,
      typeof Schema.Boolean
    >,
  ),
  generativeUi: Schema.Boolean,
})

export const PreferencesInput = Schema.Struct({
  /** The person's own switch: off, nothing of AI shows for them but this switch. */
  enabled: Schema.optionalKey(Schema.Boolean),
  autoApproveTools: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(100))).check(Schema.isMaxLength(50)),
  ),
  generativeUi: Schema.optionalKey(Schema.Boolean),
})

/**
 * A person's own choices: AI at all, tools that may act without asking, and generated blocks in
 * answers.
 */
export interface Preferences {
  readonly enabled: boolean
  /** Full names of auto-approvable tools whose proposals are made at once, as the assistant. */
  readonly autoApproveTools: ReadonlyArray<string>
  readonly generativeUi: boolean
}

/** The workspace's providers and settings, and each person's preferences. */
export interface Config {
  readonly settings: () => Promise<Settings>
  readonly saveSettings: (input: typeof SettingsInput.Type) => Promise<Settings>
  readonly providers: () => Promise<ReadonlyArray<ProviderView>>
  readonly createProvider: (
    input: typeof ProviderInput.Type & { readonly name: string },
  ) => Promise<ProviderView>
  readonly updateProvider: (
    providerId: string,
    patch: typeof ProviderPatch.Type,
  ) => Promise<ProviderView>
  readonly deleteProvider: (providerId: string) => Promise<void>
  /** What calls would need after `patch`, not stored yet. */
  readonly patched: (
    providerId: string,
    patch: typeof ProviderPatch.Type,
  ) => Promise<ProviderConfig>
  /** How a test went, with the model it tried and the models the provider listed. */
  readonly recordTest: (
    providerId: string,
    result: {
      readonly ok: boolean
      readonly error: string | null
      readonly chatModel: string
      readonly models?: ReadonlyArray<ModelInfo>
    },
  ) => Promise<void>
  /** What a call to the provider needs, its key opened for the call; `null` when it is gone. */
  readonly providerConfig: (providerId: string) => Promise<ProviderConfig | null>
  readonly preferences: (userId: string) => Promise<Preferences>
  readonly savePreferences: (
    userId: string,
    input: typeof PreferencesInput.Type,
  ) => Promise<Preferences>
}

/** A provider as an admin sees it: never its key, only whether it has one and its end. */
export interface ProviderView {
  readonly id: string
  readonly kind: ProviderKind
  readonly name: string
  readonly baseUrl: string
  readonly chatModel: string
  readonly embeddingModel: string
  readonly embeddingDimensions: number
  /** What the provider listed at its last test; empty when it has no list. */
  readonly models: ReadonlyArray<ModelInfo>
  readonly hasKey: boolean
  readonly keyLast4: string | null
  readonly status: "untested" | "ok" | "failed"
  readonly lastTestedAt: Date | null
  readonly lastTestError: string | null
}

interface ProviderRow {
  readonly id: string
  readonly kind: ProviderKind
  readonly name: string
  readonly base_url: string
  readonly key_last4: string | null
  readonly chat_model: string
  readonly embedding_model: string
  readonly embedding_dimensions: number
  readonly models: ReadonlyArray<ModelInfo>
  readonly status: ProviderView["status"]
  readonly last_tested_at: Date | null
  readonly last_test_error: string | null
}

const viewOf = (row: ProviderRow): ProviderView => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  baseUrl: row.base_url,
  chatModel: row.chat_model,
  embeddingModel: row.embedding_model,
  embeddingDimensions: row.embedding_dimensions,
  models: row.models,
  hasKey: row.key_last4 !== null,
  keyLast4: row.key_last4,
  status: row.status,
  lastTestedAt: row.last_tested_at,
  lastTestError: row.last_test_error,
})

/** The component secret that holds a provider's key. */
const keyName = (providerId: string) => `provider.${providerId}`

/** Refuses a base URL that is no http(s) address or carries credentials; where it may point is
 * `host.net.fetch`'s to say at every call (`COMPONENT_PRIVATE_HOSTS` for one on the own network). */
const checkBaseUrl = (kind: ProviderKind, raw: string | undefined) => {
  const value = raw?.trim() ?? ""
  if (value === "") {
    if (kind === "openai_compatible")
      throw invalid("An OpenAI-compatible provider needs a base URL")
    return ""
  }
  if (!URL.canParse(value)) throw invalid("The base URL is not a valid URL")
  const url = new URL(value)
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw invalid("The base URL must be an http or https address")
  }
  if (url.username !== "" || url.password !== "") {
    throw invalid("The base URL must not contain credentials")
  }
  return value
}

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error ? error.code : undefined

/**
 * Why the server will not let the assistant reach `baseUrl`, said so the admin can act: a private
 * address needs its host and port listed in `COMPONENT_PRIVATE_HOSTS`. `null` when it may be
 * reached (or fails for a reason only a call shows). A private address passes the policy only when
 * listed, which the component cannot read: a listed one gets as far as the connection.
 */
export const privateRefusal = async (
  net: ServerHost["net"],
  baseUrl: string,
): Promise<string | null> => {
  if (baseUrl === "" || !URL.canParse(baseUrl)) return null
  const url = new URL(baseUrl)
  const hostname = url.hostname.replace(/^\[|\]$/g, "")
  try {
    await net.resolvePublic(hostname)
    return null
  } catch (error) {
    if (codeOf(error) !== "not_public") return null
  }
  try {
    const response = await net.fetch(baseUrl, { timeoutMs: 3000, maxBytes: 1024 })
    await response.body?.cancel()
    return null
  } catch (error) {
    const code = codeOf(error)
    if (code !== "not_public" && code !== "refused") return null
  }
  const port = url.port || (url.protocol === "http:" ? "80" : "443")
  return `${url.host} is a private address, and the server does not let the assistant reach it. To allow it, add assistant=${hostname}:${port} to COMPONENT_PRIVATE_HOSTS in the server's environment and restart the server.`
}

export const createConfig = (host: ServerHost): Config => {
  const providerRow = async (providerId: string) => {
    if (!isUuid(providerId)) return undefined
    const [row] = await host.db.query<ProviderRow>("select * from ai_providers where id = $1", [
      providerId,
    ])
    return row
  }

  const settings = async (): Promise<Settings> => {
    const [row] = await host.db.query<{
      enabled: boolean
      default_provider_id: string | null
      embedding_provider_id: string | null
      allowed_roles: ReadonlyArray<string>
      monthly_token_budget: number | null
      conversation_retention_days: number
      features: Partial<Record<string, boolean>>
      generative_ui: boolean
    }>("select * from ai_settings where id = 1")
    if (row === undefined) return DEFAULT_SETTINGS
    return {
      enabled: row.enabled,
      defaultProviderId: row.default_provider_id,
      embeddingProviderId: row.embedding_provider_id,
      allowedRoles: row.allowed_roles.filter((role): role is Settings["allowedRoles"][number] =>
        (ROLES as ReadonlyArray<string>).includes(role),
      ),
      monthlyTokenBudget: row.monthly_token_budget,
      conversationRetentionDays: row.conversation_retention_days,
      // A switch the row has no value for is on, as features added later start.
      features: Object.fromEntries(
        FEATURES.map((feature) => [feature, row.features[feature] !== false]),
      ) as Features,
      generativeUi: row.generative_ui,
    }
  }

  const saveSettings = async (input: typeof SettingsInput.Type): Promise<Settings> => {
    for (const id of [input.defaultProviderId, input.embeddingProviderId]) {
      if (id !== null && (await providerRow(id)) === undefined) throw notFound()
    }
    if (input.embeddingProviderId !== null) {
      const row = await providerRow(input.embeddingProviderId)
      if (row !== undefined && (row.embedding_model === "" || row.embedding_dimensions === 0)) {
        throw invalid("The embedding provider has no embedding model")
      }
    }
    await host.db.query(
      `insert into ai_settings (id, enabled, default_provider_id, embedding_provider_id,
         allowed_roles, monthly_token_budget, conversation_retention_days, features, generative_ui)
       values (1, $1, $2, $3, $4, $5, $6, $7::text::jsonb, $8)
       on conflict (id) do update set enabled = excluded.enabled,
         default_provider_id = excluded.default_provider_id,
         embedding_provider_id = excluded.embedding_provider_id,
         allowed_roles = excluded.allowed_roles,
         monthly_token_budget = excluded.monthly_token_budget,
         conversation_retention_days = excluded.conversation_retention_days,
         features = excluded.features, generative_ui = excluded.generative_ui, updated_at = now()`,
      [
        input.enabled,
        input.defaultProviderId,
        input.embeddingProviderId,
        [...input.allowedRoles],
        input.monthlyTokenBudget,
        input.conversationRetentionDays,
        JSON.stringify(input.features),
        input.generativeUi,
      ],
    )
    return settings()
  }

  const providers = async (): Promise<ReadonlyArray<ProviderView>> =>
    (await host.db.query<ProviderRow>("select * from ai_providers order by created_at, id")).map(
      viewOf,
    )

  const createProvider: Config["createProvider"] = async (input) => {
    const id = crypto.randomUUID()
    const baseUrl = checkBaseUrl(input.kind, input.baseUrl)
    const apiKey = input.apiKey?.trim() ?? ""
    if (apiKey !== "") await host.secrets.set(keyName(id), apiKey)
    await host.db.query(
      `insert into ai_providers (id, kind, name, base_url, key_last4, chat_model, embedding_model,
         embedding_dimensions) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        id,
        input.kind,
        input.name,
        baseUrl,
        apiKey === "" ? null : apiKey.slice(-4),
        input.chatModel ?? "",
        input.embeddingModel ?? "",
        input.embeddingDimensions ?? 0,
      ],
    )
    const row = await providerRow(id)
    if (row === undefined) throw notFound()
    return viewOf(row)
  }

  /** The address after `patch`. */
  const movedTo = (row: ProviderRow, patch: typeof ProviderPatch.Type) => {
    const baseUrl =
      patch.baseUrl === undefined ? row.base_url : checkBaseUrl(row.kind, patch.baseUrl)
    // The stored key never follows the provider to another address: whoever moves it gives it again.
    if (baseUrl !== row.base_url && (patch.apiKey?.trim() ?? "") === "") {
      throw invalid("Changing the base URL needs the API key again")
    }
    return baseUrl
  }

  const patched: Config["patched"] = async (providerId, patch) => {
    const row = await providerRow(providerId)
    if (row === undefined) throw notFound()
    const apiKey = patch.apiKey?.trim()
    return configOf(
      {
        ...row,
        base_url: movedTo(row, patch),
        chat_model: patch.chatModel ?? row.chat_model,
        embedding_model: patch.embeddingModel ?? row.embedding_model,
        embedding_dimensions: patch.embeddingDimensions ?? row.embedding_dimensions,
      },
      apiKey === undefined ? await keyOf(row) : apiKey === "" ? null : apiKey,
    )
  }

  const updateProvider = async (
    providerId: string,
    patch: typeof ProviderPatch.Type,
  ): Promise<ProviderView> => {
    const row = await providerRow(providerId)
    if (row === undefined) throw notFound()
    const baseUrl = movedTo(row, patch)
    let last4 = row.key_last4
    if (patch.apiKey !== undefined) {
      const apiKey = patch.apiKey.trim()
      if (apiKey === "") await host.secrets.delete(keyName(providerId))
      else await host.secrets.set(keyName(providerId), apiKey)
      last4 = apiKey === "" ? null : apiKey.slice(-4)
    }
    await host.db.query(
      `update ai_providers set name = $2, base_url = $3, key_last4 = $4, chat_model = $5,
         embedding_model = $6, embedding_dimensions = $7, updated_at = now() where id = $1`,
      [
        providerId,
        patch.name ?? row.name,
        baseUrl,
        last4,
        patch.chatModel ?? row.chat_model,
        patch.embeddingModel ?? row.embedding_model,
        patch.embeddingDimensions ?? row.embedding_dimensions,
      ],
    )
    const updated = await providerRow(providerId)
    if (updated === undefined) throw notFound()
    return viewOf(updated)
  }

  const deleteProvider = async (providerId: string) => {
    if ((await providerRow(providerId)) === undefined) throw notFound()
    await host.db.query("delete from ai_providers where id = $1", [providerId])
    await host.secrets.delete(keyName(providerId))
  }

  const recordTest: Config["recordTest"] = async (providerId, result) => {
    await host.db.query(
      `update ai_providers set status = $2, last_tested_at = now(), last_test_error = $3,
         chat_model = $4, models = coalesce($5::text::jsonb, models) where id = $1`,
      [
        providerId,
        result.ok ? "ok" : "failed",
        result.error,
        result.chatModel,
        result.models === undefined ? null : JSON.stringify(result.models),
      ],
    )
  }

  const keyOf = async (row: ProviderRow) =>
    row.key_last4 === null ? null : host.secrets.get(keyName(row.id))

  const configOf = (row: ProviderRow, apiKey: string | null): ProviderConfig => ({
    id: row.id,
    kind: row.kind,
    apiKey,
    baseUrl: row.kind === "google" ? GOOGLE_BASE_URL : row.base_url === "" ? null : row.base_url,
    chatModel: row.chat_model,
    embeddingModel: row.embedding_model === "" ? null : row.embedding_model,
    embeddingDimensions: row.embedding_dimensions === 0 ? null : row.embedding_dimensions,
  })

  const providerConfig = async (providerId: string): Promise<ProviderConfig | null> => {
    const row = await providerRow(providerId)
    return row === undefined ? null : configOf(row, await keyOf(row))
  }

  const preferences = async (userId: string): Promise<Preferences> => {
    const [row] = await host.db.query<{
      enabled: boolean
      auto_approve_tools: ReadonlyArray<string>
      generative_ui: boolean
    }>(
      "select enabled, auto_approve_tools, generative_ui from ai_user_preferences where user_id = $1",
      [userId],
    )
    return {
      enabled: row?.enabled ?? true,
      autoApproveTools: row?.auto_approve_tools ?? [],
      generativeUi: row?.generative_ui ?? true,
    }
  }

  const savePreferences = async (userId: string, input: typeof PreferencesInput.Type) => {
    const current = await preferences(userId)
    await host.db.query(
      `insert into ai_user_preferences (user_id, auto_approve_tools, generative_ui, enabled)
       values ($1, $2, $3, $4)
       on conflict (user_id) do update set auto_approve_tools = excluded.auto_approve_tools,
         generative_ui = excluded.generative_ui, enabled = excluded.enabled, updated_at = now()`,
      [
        userId,
        [...(input.autoApproveTools ?? current.autoApproveTools)],
        input.generativeUi ?? current.generativeUi,
        input.enabled ?? current.enabled,
      ],
    )
    return preferences(userId)
  }

  return {
    settings,
    saveSettings,
    providers,
    createProvider,
    updateProvider,
    deleteProvider,
    patched,
    recordTest,
    providerConfig,
    preferences,
    savePreferences,
  }
}

/** Whether `value` looks like an id, before it goes into a query typed `uuid`. */
export const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
