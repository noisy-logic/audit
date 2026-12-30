/**
 * Whether there is any AI for a person now, the one answer every AI entry point hangs on: the
 * workspace switched it on, a provider is configured, the person's role may use it and, for a
 * feature, that feature is on. The component being enabled is the host's part: a disabled
 * component answers nothing. Usage is metered per call against each person's monthly budget.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import {
  type Config,
  type Feature,
  FEATURES,
  type Features,
  type ProviderConfig,
  type Settings,
} from "./config.ts"
import { Refused, unavailable } from "./http.ts"

/** What the interface asks before it shows anything of AI to a person. */
export interface Availability {
  readonly available: boolean
  /**
   * Why not: the workspace has it off, no provider, the person's role may not use it, or the
   * person turned it off for themselves (`opted_out`: only their own switch shows then).
   */
  readonly reason: "off" | "no_provider" | "not_allowed" | "opted_out" | null
  /** Each feature, all off when `available` is false. */
  readonly features: Features
  /** Answers may include generated blocks: the workspace's switch and the person's own. */
  readonly generativeUi: boolean
  /** The workspace's switch alone: while it is off, nobody can turn their own on. */
  readonly generativeUiWorkspace: boolean
  readonly monthlyTokenBudget: number | null
  readonly usedTokens: number
}

/** What a call for a person needs, once it is allowed. */
export interface Allowed {
  readonly settings: Settings
  readonly provider: ProviderConfig
  readonly generativeUi: boolean
}

/** Tokens a model call used. */
export interface TokenCount {
  readonly inputTokens: number
  readonly outputTokens: number
}

/** A model call recorded before it is made, with an estimate. */
export interface UsageReservation {
  /** Puts in what the call really used. */
  readonly settle: (tokens: TokenCount) => Promise<void>
}

/** Whether there is AI for a person, and the metering of each call against their budget. */
export interface Access {
  readonly availability: (userId: string) => Promise<Availability>
  /**
   * What a call for `userId` needs, checked now: AI there for them, `feature` on and budget left.
   * Refuses otherwise, before any provider is reached.
   */
  readonly allow: (userId: string, feature: Feature) => Promise<Allowed>
  /** Records a call before it is made, with an estimate; `settle` puts in what it really used. */
  readonly reserve: (entry: {
    readonly userId: string | null
    readonly providerId: string
    readonly feature: Feature | "embedding" | "connection_test"
    readonly model: string
    readonly estimate: number
  }) => Promise<UsageReservation>
  /** Tokens the person used this calendar month (UTC). */
  readonly usedTokens: (userId: string, now?: Date) => Promise<number>
}

const startOfMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))

/** Provider calls one person may start per minute, with or without a budget. */
const CALLS_PER_MINUTE = 60
const RATE_WINDOW_MS = 60_000

/** About four characters per token, for a reservation before the provider reports its count. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4)

export const createAccess = (host: ServerHost, config: Config): Access => {
  /** Calls per person in the current minute, in this process's memory. */
  const windows = new Map<string, { count: number; resetAt: number }>()
  const checkRate = (userId: string) => {
    const now = Date.now()
    const current = windows.get(userId)
    if (current === undefined || current.resetAt <= now) {
      if (windows.size > 10_000) {
        for (const [id, window] of windows) if (window.resetAt <= now) windows.delete(id)
      }
      windows.set(userId, { count: 1, resetAt: now + RATE_WINDOW_MS })
      return
    }
    current.count += 1
    if (current.count > CALLS_PER_MINUTE) {
      const seconds = Math.ceil((current.resetAt - now) / 1000)
      throw new Refused(429, "rate_limited", `Too many AI calls; try again in ${seconds} s`)
    }
  }
  const usedTokens = async (userId: string, now = new Date()) => {
    const [row] = await host.db.query<{ used: number }>(
      `select coalesce(sum(input_tokens + output_tokens), 0)::int as used from ai_usage
       where user_id = $1 and created_at >= $2`,
      [userId, startOfMonth(now)],
    )
    return row?.used ?? 0
  }

  /** The reason AI is not there for the person, or `null` with what a call needs. */
  const check = async (userId: string) => {
    const settings = await config.settings()
    if (!settings.enabled) return { reason: "off" as const, settings }
    const person = await host.people.get(userId)
    if (person === null || !settings.allowedRoles.includes(person.role)) {
      return { reason: "not_allowed" as const, settings }
    }
    const provider =
      settings.defaultProviderId === null
        ? null
        : await config.providerConfig(settings.defaultProviderId)
    if (provider === null) return { reason: "no_provider" as const, settings }
    return { reason: null, settings, provider }
  }

  const availability = async (userId: string): Promise<Availability> => {
    const found = await check(userId)
    const preferences = await config.preferences(userId)
    const available = found.reason === null && preferences.enabled
    return {
      available,
      reason: found.reason ?? (preferences.enabled ? null : "opted_out"),
      features: Object.fromEntries(
        FEATURES.map((feature) => [feature, available && found.settings.features[feature]]),
      ) as Features,
      generativeUi: available && found.settings.generativeUi && preferences.generativeUi,
      generativeUiWorkspace: found.settings.generativeUi,
      monthlyTokenBudget: found.settings.monthlyTokenBudget,
      usedTokens: await usedTokens(userId),
    }
  }

  const allow = async (userId: string, feature: Feature): Promise<Allowed> => {
    const found = await check(userId)
    if (found.reason === "off") throw unavailable("AI is off for this workspace")
    if (found.reason === "not_allowed") throw unavailable("Your role may not use AI")
    if (found.reason === "no_provider" || found.provider === undefined) {
      throw unavailable("No AI provider is configured")
    }
    if (!found.settings.features[feature]) throw unavailable(`AI ${feature} is off`)
    const preferences = await config.preferences(userId)
    if (!preferences.enabled) throw unavailable("You turned AI off for yourself")
    const budget = found.settings.monthlyTokenBudget
    if (budget !== null && (await usedTokens(userId)) >= budget) {
      throw unavailable("Your monthly AI budget is used up")
    }
    return {
      settings: found.settings,
      provider: found.provider,
      generativeUi: found.settings.generativeUi && preferences.generativeUi,
    }
  }

  const reserve: Access["reserve"] = async (entry) => {
    const id = crypto.randomUUID()
    const userId = entry.userId
    if (userId !== null) checkRate(userId)
    // Trying a provider is setting AI up, not using it: a used up budget never locks an admin out.
    const budget =
      userId === null || entry.feature === "connection_test"
        ? null
        : (await config.settings()).monthlyTokenBudget
    await host.db.transaction(async (tx) => {
      if (userId !== null && budget !== null) {
        // One person's reservations one at a time: concurrent turns cannot together pass the
        // budget, since each counts the estimates the others reserved.
        await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`ai_usage:${userId}`])
        const [row] = await tx.query<{ used: number }>(
          `select coalesce(sum(input_tokens + output_tokens), 0)::int as used from ai_usage
           where user_id = $1 and created_at >= $2`,
          [userId, startOfMonth(new Date())],
        )
        if ((row?.used ?? 0) >= budget) throw unavailable("Your monthly AI budget is used up")
      }
      await tx.query(
        `insert into ai_usage (id, user_id, provider_id, feature, model, input_tokens)
         values ($1, $2, $3, $4, $5, $6)`,
        [id, userId, entry.providerId, entry.feature, entry.model, entry.estimate],
      )
    })
    return {
      settle: async (tokens) => {
        await host.db.query(
          "update ai_usage set input_tokens = $2, output_tokens = $3 where id = $1",
          [id, tokens.inputTokens, tokens.outputTokens],
        )
      },
    }
  }

  return { availability, allow, reserve, usedTokens }
}
