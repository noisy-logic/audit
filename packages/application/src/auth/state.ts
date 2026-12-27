/**
 * The active provider: which one, its configuration, and whether it can be used right now.
 */
import { BUILTIN_PROVIDER } from "@audit/domain/auth/schema"
import { AuthUnavailable, ValidationError } from "@audit/domain/errors"
import { Effect } from "effect"
import { sha256Hex } from "../shared/tokens.ts"
import { AuthStore, type AuthStateRecord } from "./ports.ts"
import { type AuthProvider, AuthProviders, type ProviderSettings } from "./provider.ts"
import { openSettings } from "./provider-settings.ts"

/** JSON with object keys sorted at every level, so equal settings always hash alike. */
const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical)
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.keys(value)
      .toSorted()
      .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
  )
}

/**
 * What a configuration is: provider, issuer and settings. A test sign-in and a switch must name the
 * same digest, and a change of issuer or base URL is a change of digest, so it is a switch.
 */
export const configDigest = (
  provider: string,
  issuer: string,
  settings: Readonly<Record<string, unknown>>,
): string => sha256Hex(JSON.stringify(canonical({ issuer, provider, settings })))

/**
 * The active provider, loaded and usable, with its configuration opened for it (`settings`);
 * `AuthUnavailable` otherwise (a 503, never a 401).
 */
export const activeProvider = Effect.gen(function* () {
  const providers = yield* AuthProviders
  const store = yield* AuthStore
  if (providers.recoveryMode) {
    return yield* new AuthUnavailable({
      message: "The server is in recovery mode; only the owner's recovery link signs in",
    })
  }
  const state = yield* store.state()
  const provider = providers.get(state.provider)
  if (provider === undefined) {
    return yield* new AuthUnavailable({
      message: `The sign-in provider "${state.provider}" is not loaded`,
    })
  }
  const settings = yield* openSettings(provider.id, state.settings)
  return { provider, state, settings } as {
    readonly provider: AuthProvider
    readonly state: AuthStateRecord
    readonly settings: ProviderSettings
  }
})

/** The opened settings `providerId` signs people in with now; null when it is not the active one. */
export const settingsIfActive = (providerId: string) =>
  Effect.gen(function* () {
    const state = yield* (yield* AuthStore).state()
    return state.provider === providerId ? yield* openSettings(providerId, state.settings) : null
  })

/**
 * For what only the built-in provider does (a password set on the join page, a reset link, the
 * reset of an authenticator app): refused while another provider signs people in.
 */
export const requireBuiltinActive = (action: string) =>
  Effect.gen(function* () {
    const state = yield* (yield* AuthStore).state()
    if (state.provider !== BUILTIN_PROVIDER) {
      return yield* new ValidationError({
        message: `People sign in through "${state.provider}", which manages this; ${action} applies only to the built-in provider`,
        field: "provider",
      })
    }
  })
