/**
 * The steps before the owner may switch the workspace to another sign-in provider, as the server
 * checks them (`application/auth/switching.ts`): saved settings, a test sign-in by the owner with
 * exactly those settings under 15 minutes old, and no second-factor policy the provider cannot
 * meet. The page also wants the who-would-match report read before anyone is moved.
 */
import { ApiError } from "./api.ts"

/** How long the server lets a test sign-in stand for a switch. */
export const TEST_MS = 15 * 60_000

/** The owner's latest test sign-in: which settings it was for and when. */
export interface TestedSignIn {
  readonly digest: string
  readonly at: Date
}

/** What is still missing before "Switch", in the order the person does it. */
export type SwitchStep = "save" | "complete" | "test" | "expired" | "report" | "blocked"

export interface SwitchState {
  /** The settings form has changes that are not saved. */
  readonly unsaved: boolean
  /** The saved draft's digest, null when the provider refuses the saved settings. */
  readonly digest: string | null
  readonly tested: TestedSignIn | undefined
  /** The who-would-match report, for the digest it was run on. */
  readonly report: { readonly digest: string; readonly blocker: string | null } | undefined
  readonly now: number
}

/** Milliseconds a test sign-in still counts for `digest`; 0 when none does. */
export const testRemaining = (
  tested: TestedSignIn | undefined,
  digest: string | null,
  now: number,
): number =>
  tested === undefined || digest === null || tested.digest !== digest
    ? 0
    : Math.max(0, tested.at.getTime() + TEST_MS - now)

/** Whole minutes left, rounded up, so "1" holds until the last second. */
export const minutesLeft = (remaining: number) => Math.ceil(remaining / 60_000)

/** The steps still missing; empty when "Switch" may be used. */
export const missingSteps = (state: SwitchState): ReadonlyArray<SwitchStep> => {
  if (state.unsaved) return ["save"]
  if (state.digest === null) return ["complete"]
  const steps: Array<SwitchStep> = []
  if (testRemaining(state.tested, state.digest, state.now) === 0) {
    steps.push(
      state.tested !== undefined && state.tested.digest === state.digest ? "expired" : "test",
    )
  }
  if (state.report === undefined || state.report.digest !== state.digest) steps.push("report")
  else if (state.report.blocker !== null) steps.push("blocked")
  return steps
}

/** What came back from a test sign-in by redirect: `#test=ok`, or `#error=<reason>`. */
export type TestReturn =
  | { readonly _tag: "Tested" }
  | { readonly _tag: "Refused"; readonly reason: string }

/** Reads a test sign-in's answer from an address fragment; null when it is none. */
export const parseTestReturn = (hash: string): TestReturn | null => {
  const fragment = new URLSearchParams(hash.replace(/^#/, ""))
  if (fragment.get("test") === "ok") return { _tag: "Tested" }
  const error = fragment.get("error")
  return error === null ? null : { _tag: "Refused", reason: error }
}

/** Why the server refused a test sign-in, as the page explains it. */
export type TestRefusal =
  | "credentials"
  | "second_step"
  | "password_rule"
  | "other_account"
  | "changed"
  | "limited"
  | "unavailable"
  | "unknown"

/**
 * Reads a refused test sign-in (`POST /api/auth/providers/:id/test`): the server says which field
 * failed; its words tell a second step from wrong credentials, as it has no other mark for it.
 */
export const testRefusal = (error: unknown, builtin: boolean): TestRefusal => {
  if (!(error instanceof ApiError)) return "unknown"
  if (error._tag === "RateLimited") return "limited"
  if (error._tag === "AuthUnavailable") return "unavailable"
  if (error._tag !== "ValidationError") return "unknown"
  const detail = error.detail as { readonly field?: unknown; readonly message?: unknown }
  const message = typeof detail.message === "string" ? detail.message : ""
  if (detail.field === "password") {
    if (builtin) return "password_rule"
    return message.includes("second step") ? "second_step" : "credentials"
  }
  if (message.includes("someone else")) return "other_account"
  if (message.includes("changed")) return "changed"
  return "unknown"
}
