/**
 * A provider's `secret` settings (a client secret, a shared key) at rest: sealed under the server
 * secret wherever settings are stored (the draft and the active configuration), opened only to
 * hand them to the provider, and never sent back to a browser or written to the audit trail.
 * `audit rotate-secret` reseals them.
 */
import { Effect, Redacted } from "effect"
import { type Sealed, Secrets } from "../shared/secrets.ts"
import type { AuthProvider, ProviderSettings } from "./provider.ts"

const SEALED = "$sealed"

const purposeOf = (provider: string, field: string) => `auth-provider-setting:${provider}:${field}`

const isSealed = (value: unknown): value is { readonly [SEALED]: Sealed } =>
  typeof value === "object" && value !== null && SEALED in value

const secretNames = (provider: AuthProvider) =>
  new Set(provider.fields.filter((field) => field.kind === "secret").map((field) => field.name))

const present = (value: unknown) => typeof value === "string" && value !== ""

/** Settings a provider configured, its secret fields sealed, to store. */
export const sealSettings = (provider: AuthProvider, settings: ProviderSettings) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets
    const secret = secretNames(provider)
    const sealed: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(settings)) {
      sealed[key] =
        secret.has(key) && typeof value === "string"
          ? { [SEALED]: yield* secrets.seal(purposeOf(provider.id, key), value) }
          : value
    }
    return sealed as ProviderSettings
  })

/** Stored settings as the provider takes them: every sealed value opened. */
export const openSettings = (providerId: string, settings: ProviderSettings) =>
  Effect.gen(function* () {
    if (!Object.values(settings).some(isSealed)) return settings
    const secrets = yield* Secrets
    const opened: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(settings)) {
      opened[key] = isSealed(value)
        ? Redacted.value(yield* secrets.open(purposeOf(providerId, key), value[SEALED]))
        : value
    }
    return opened as ProviderSettings
  })

/** What the owner's page shows of stored settings: no secret, only which ones are set. */
export const visibleSettings = (provider: AuthProvider, stored: ProviderSettings) => {
  const secret = secretNames(provider)
  const settings: Record<string, unknown> = {}
  const secretsSet: Array<string> = []
  for (const [key, value] of Object.entries(stored)) {
    if (secret.has(key) || isSealed(value)) {
      if (isSealed(value) || present(value)) secretsSet.push(key)
    } else settings[key] = value
  }
  return { settings, secretsSet }
}

/**
 * A save's settings: a secret field left out or empty keeps the value stored (`opened`). `kept`
 * names those fields, which must be entered again when the address changes.
 */
export const withKeptSecrets = (
  provider: AuthProvider,
  input: ProviderSettings,
  opened: ProviderSettings,
) => {
  const merged: Record<string, unknown> = { ...input }
  const kept: Array<string> = []
  for (const name of secretNames(provider)) {
    if (!present(merged[name]) && present(opened[name])) {
      merged[name] = opened[name]
      kept.push(name)
    }
  }
  return { settings: merged as ProviderSettings, kept }
}

/** Stored settings with each sealed value passed through `reseal` (`audit rotate-secret`). */
export const resealSettings = <E>(
  providerId: string,
  settings: ProviderSettings,
  reseal: (purpose: string, sealed: Sealed, what: string) => Effect.Effect<Sealed, E>,
) =>
  Effect.gen(function* () {
    const resealed: Record<string, unknown> = {}
    let count = 0
    for (const [key, value] of Object.entries(settings)) {
      if (!isSealed(value)) {
        resealed[key] = value
        continue
      }
      const what = `setting ${key} of sign-in provider ${providerId}`
      resealed[key] = { [SEALED]: yield* reseal(purposeOf(providerId, key), value[SEALED], what) }
      count++
    }
    return { settings: resealed as ProviderSettings, count }
  })
