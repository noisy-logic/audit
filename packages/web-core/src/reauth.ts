/**
 * Confirming it is you, without a framework: an action the server answers with "proof required"
 * asks the person once (how depends on the active provider), gets a proof, and runs again with
 * it, once. The interface only draws the dialog, through the prompt it registers
 * (`setReauthPrompt`); cancelling ends the action quietly.
 */
import {
  type OwnSecurity,
  PROOF_REQUIRED,
  REAUTH_PROOF_HEADER,
  type ReauthAction,
} from "@audit/domain/auth/schema"
import { ApiError, callApi } from "./api.ts"

/** How the dialog confirms, best first: what the active provider offers this session. */
export type ReauthWay =
  | { readonly _tag: "Password" }
  /** An authenticator code, for an account without a password. */
  | { readonly _tag: "Code" }
  /** Signing in with the provider again; the page leaves and comes back with the proof. */
  | { readonly _tag: "Redirect" }
  /** A code printed on the server by `audit auth reauth-code`. */
  | { readonly _tag: "ServerCode" }

export type ReauthAnswer =
  | { readonly password: string }
  | { readonly code: string }
  | { readonly serverCode: string }
  | { readonly redirect: true }

export interface ReauthRequest {
  readonly action: ReauthAction
  /** The ways to offer, best first; the first is the default. */
  readonly ways: ReadonlyArray<ReauthWay>
  /** Why the previous answer was refused, to show in the dialog; null the first time. */
  readonly refused: string | null
}

/** Draws the dialog and resolves with the answer, or null when the person cancels. */
export type ReauthPrompt = (request: ReauthRequest) => Promise<ReauthAnswer | null>

/** The action was cancelled at the confirmation dialog: nothing to report. */
export class ReauthCancelled extends Error {
  constructor() {
    super("cancelled")
    this.name = "ReauthCancelled"
  }
}

let prompt: ReauthPrompt | null = null

/** The interface registers its dialog once; actions use it through `withProof`. */
export const setReauthPrompt = (next: ReauthPrompt | null): void => {
  prompt = next
}

/** Whether `error` is the server asking for a fresh proof. */
export const isProofRequired = (error: unknown): boolean =>
  error instanceof ApiError &&
  error._tag === "Forbidden" &&
  typeof error.detail === "object" &&
  error.detail !== null &&
  "message" in error.detail &&
  error.detail.message === PROOF_REQUIRED

/** The ways to confirm, from the session's own security (`GET /api/auth/security`). */
export const reauthWays = (security: Pick<OwnSecurity, "reauthentication">): Array<ReauthWay> => {
  const offered = new Set(security.reauthentication)
  const ways: Array<ReauthWay> = []
  if (offered.has("password")) ways.push({ _tag: "Password" })
  if (offered.has("code")) ways.push({ _tag: "Code" })
  if (offered.has("redirect")) ways.push({ _tag: "Redirect" })
  if (offered.has("server_code")) ways.push({ _tag: "ServerCode" })
  return ways
}

/** What the dialog says when an answer was refused. */
const refusalOf = (error: unknown): string =>
  error instanceof ApiError && error._tag === "RateLimited"
    ? "rate_limited"
    : error instanceof ApiError && error._tag === "ValidationError"
      ? "invalid"
      : "wrong"

export interface ProofDeps {
  readonly prompt: ReauthPrompt
  readonly security: () => Promise<Pick<OwnSecurity, "reauthentication">>
  readonly reauthenticate: (
    input: { readonly action: ReauthAction } & Exclude<ReauthAnswer, { readonly redirect: true }>,
  ) => Promise<string>
  /** Starts the provider's sign-in again; the page leaves. */
  readonly redirect: (action: ReauthAction) => Promise<never>
}

/**
 * Runs `request` without a proof; if the server asks for one, asks the person, gets a proof and
 * runs `request` once more with it. Rejects with `ReauthCancelled` when the person cancels, and
 * with the request's own error otherwise.
 */
export const withProofUsing = async <A>(
  deps: ProofDeps,
  action: ReauthAction,
  request: (headers: Readonly<Record<string, string>>) => Promise<A>,
): Promise<A> => {
  try {
    return await request({})
  } catch (error) {
    if (!isProofRequired(error)) throw error
  }
  const ways = reauthWays(await deps.security())
  let refused: string | null = null
  for (;;) {
    const answer = await deps.prompt({ action, ways, refused })
    if (answer === null) throw new ReauthCancelled()
    if ("redirect" in answer) return deps.redirect(action)
    let proof: string
    try {
      proof = await deps.reauthenticate({ action, ...answer })
    } catch (error) {
      refused = refusalOf(error)
      if (refused === "rate_limited") throw error
      continue
    }
    return request({ [REAUTH_PROOF_HEADER]: proof })
  }
}

const liveDeps = (): ProofDeps => {
  return {
    // Read when needed: an action that needs no proof runs before any dialog is registered.
    prompt: (request) =>
      prompt === null
        ? Promise.reject(new Error("No confirmation dialog is registered (setReauthPrompt)"))
        : prompt(request),
    security: () => callApi((api) => api.authSession.security()),
    reauthenticate: (input) =>
      callApi((api) => api.authSession.reauthenticate({ payload: input })).then(
        (issued) => issued.proof,
      ),
    redirect: async (action) => {
      const returnTo = `${window.location.pathname}${window.location.search}`
      const started = await callApi((api) =>
        api.auth.redirectStart({ payload: { purpose: "reauthenticate", action, returnTo } }),
      )
      window.location.assign(started.url)
      return new Promise<never>(() => {})
    },
  }
}

/** `withProofUsing` with the registered dialog and the live API. */
export const withProof = <A>(
  action: ReauthAction,
  request: (headers: Readonly<Record<string, string>>) => Promise<A>,
): Promise<A> => withProofUsing(liveDeps(), action, request)
