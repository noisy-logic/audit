/**
 * What the assistant's browser code reads from its own routes, typed by the server's modules (the
 * same package), and the few reads every place shares.
 */
import { ComponentApiError, type WebContext } from "@audit/component-sdk/web"
import type { Availability } from "../access.ts"
import type { Preferences, ProviderView, Settings } from "../config.ts"
import type { Conversation, Message } from "../conversations.ts"
import type { Proposal } from "../proposals.ts"
import type { ReembedStatus } from "../routes.ts"

export type { Availability, Conversation, Message, Preferences, Proposal, ProviderView, Settings }
export type { ReembedStatus }

/** A month's use, by feature, person and provider. */
export interface Usage {
  readonly month: string
  readonly byFeature: ReadonlyArray<UsageRow>
  readonly byPerson: ReadonlyArray<UsageRow>
  readonly byProvider: ReadonlyArray<UsageRow>
}

export interface UsageRow {
  readonly key: string | null
  readonly calls: number
  readonly input: number
  readonly output: number
}

export interface ConnectionTest {
  readonly ok: boolean
  readonly message: string
  readonly latencyMs: number
}

/** The query keys of its reads, under its own id. */
export const keys = {
  availability: ["assistant", "availability"] as const,
  preferences: ["assistant", "preferences"] as const,
  conversations: ["assistant", "conversations"] as const,
  proposals: ["assistant", "proposals"] as const,
  settings: ["assistant", "admin", "settings"] as const,
  providers: ["assistant", "admin", "providers"] as const,
  usage: (month: string) => ["assistant", "admin", "usage", month] as const,
  reembed: ["assistant", "admin", "reembed"] as const,
  upkeep: ["assistant", "upkeep"] as const,
}

/** What went wrong, in the terms the person can act on. */
export type FailureKind =
  | "offline"
  | "budget"
  | "provider"
  | "unavailable"
  | "unreachable"
  | "other"

export interface Failure {
  readonly kind: FailureKind
  /** The server's words, for `provider` and `other` (never a provider's own answer). */
  readonly detail: string
}

/** The kind of a failure, from the request's error or a streamed `error` event. */
export const failureOf = (error: unknown): Failure => {
  const online = typeof navigator === "undefined" || navigator.onLine
  if (!online || error instanceof TypeError) return { kind: "offline", detail: "" }
  const detail =
    error instanceof ComponentApiError
      ? (serverMessage(error.body) ?? error.message)
      : error instanceof Error
        ? error.message
        : String(error)
  if (/budget/i.test(detail)) return { kind: "budget", detail }
  // `UNREACHABLE` in `models.ts`: the reason after it is for the admin's connection test.
  if (detail.startsWith("The assistant cannot reach its provider"))
    return { kind: "unreachable", detail }
  if (detail.startsWith("The provider refused") || detail === "The model call failed")
    return { kind: "provider", detail }
  if (error instanceof ComponentApiError && error.status === 409)
    return { kind: "unavailable", detail }
  return { kind: "other", detail }
}

/** The message of the assistant's refusals, `{ error: { code, message } }`. */
export const serverMessage = (body: unknown): string | undefined => {
  const error =
    typeof body === "object" && body !== null && "error" in body ? body.error : undefined
  return typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : undefined
}

/** The answer of a route that failed, as the error `api.json` would have thrown. */
export const refusalOf = async (response: Response): Promise<ComponentApiError> => {
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    // Not JSON: its status speaks.
  }
  return new ComponentApiError(response.status, serverMessage(body) ?? `${response.status}`, body)
}

/** Copies text; `false` when the browser refuses. */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export const fetchAvailability = (context: WebContext) =>
  context.api.json<Availability>("GET", "/availability")
