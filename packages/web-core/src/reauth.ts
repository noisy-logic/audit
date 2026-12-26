/**
 * Confirming it is you, without a framework: an action the server answers with "proof required"
 * asks the person (how depends on the active provider), gets a proof, and runs again with it,
 * once. The interface only draws the dialog, through the prompt it registers (`setReauthPrompt`):
 * it stays open from the first question to the last answer, so what the person typed, and their
 * place in it, stays while an answer is checked or refused. Cancelling ends the action quietly.
 *
 * A provider that confirms by redirect takes the page away; it comes back to the same address
 * with the proof in its fragment (`takeReauthReturn`), which the same action then uses without
 * asking again.
 */
import {
  type OwnSecurity,
  PROOF_REQUIRED,
  REAUTH_PROOF_HEADER,
  ReauthAction,
} from "@audit/domain/auth/schema"
import { ApiError, callApi } from "./api.ts"
import { validationField } from "./errors.ts"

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
  /** The password with its second-step code, when the provider asked for both (`needs_code`). */
  | { readonly password: string; readonly code: string }
  | { readonly code: string }
  | { readonly serverCode: string }
  | { readonly redirect: true }

/**
 * Why the last answer did not confirm. `needs_code`: the provider wants the authenticator code
 * with the password; `no_password` / `no_code`: this account has no password / no authenticator
 * app, so another way is shown; `needs_password`: the code alone is not enough.
 */
export type ReauthRefusal =
  | "wrong"
  | "invalid"
  | "rate_limited"
  | "unavailable"
  | "network"
  | "needs_code"
  | "needs_password"
  | "no_password"
  | "no_code"

export interface ReauthRequest {
  readonly action: ReauthAction
  /** The ways to offer, best first. */
  readonly ways: ReadonlyArray<ReauthWay>
  /** The way to show: the first, or the one the last refusal points to. */
  readonly way: ReauthWay["_tag"]
  /** The password goes with an authenticator code: the dialog asks for both. */
  readonly withCode: boolean
  /** Why the previous answer was refused; null the first time. */
  readonly refused: ReauthRefusal | null
}

/** The dialog, registered by the interface while it is mounted. */
export interface ReauthPrompt {
  /** Shows `request` (opening the dialog, or updating it) and resolves with the answer; null: cancelled. */
  readonly ask: (request: ReauthRequest) => Promise<ReauthAnswer | null>
  /** The action has its proof, failed or was cancelled: the dialog closes. */
  readonly close: () => void
}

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

type TypedAnswer = Exclude<ReauthAnswer, { readonly redirect: true }>

/** What the refusal of `answer` means. The server names the field to fix in a validation error. */
const refusalOf = (error: unknown, answer: TypedAnswer): ReauthRefusal => {
  if (!(error instanceof ApiError)) return "network"
  switch (error._tag) {
    case "RateLimited":
      return "rate_limited"
    case "AuthUnavailable":
      return "unavailable"
    case "RequestError":
    case "ResponseError":
      return "network"
    case "ValidationError": {
      const field = validationField(error)
      const password = "password" in answer
      const code = "code" in answer
      if (password && !code && field === "code") return "needs_code"
      if (password && field === "password") return "no_password"
      if (!password && code && field === "password") return "needs_password"
      if (!password && code && field === "code") return "no_code"
      return "invalid"
    }
    default:
      return "wrong"
  }
}

/** The way the next question shows after `refused`, among `ways`. */
const nextWay = (
  refused: ReauthRefusal,
  current: ReauthWay["_tag"],
  ways: ReadonlyArray<ReauthWay>,
): ReauthWay["_tag"] => {
  const offered = (tag: ReauthWay["_tag"]) => ways.some((way) => way._tag === tag)
  const firstOf = (...tags: ReadonlyArray<ReauthWay["_tag"]>) => tags.find(offered) ?? current
  switch (refused) {
    case "needs_code":
    case "needs_password":
      return "Password"
    case "no_password":
      return firstOf("Code", "Redirect", "ServerCode")
    case "no_code":
      return firstOf("Password", "Redirect", "ServerCode")
    default:
      return current
  }
}

export interface ProofDeps {
  readonly prompt: ReauthPrompt
  readonly security: () => Promise<Pick<OwnSecurity, "reauthentication">>
  readonly reauthenticate: (
    input: { readonly action: ReauthAction } & TypedAnswer,
  ) => Promise<string>
  /** Starts the provider's sign-in again; the page leaves. */
  readonly redirect: (action: ReauthAction) => Promise<never>
  /** A proof the provider's redirect brought back for `action`, taken once; null: none. */
  readonly held: (action: ReauthAction) => string | null
}

/**
 * Runs `request` without a proof (or with the one a redirect brought back); if the server asks for
 * one, asks the person, gets a proof and runs `request` once more with it. Rejects with
 * `ReauthCancelled` when the person cancels, and with the request's own error otherwise.
 */
export const withProofUsing = async <A>(
  deps: ProofDeps,
  action: ReauthAction,
  request: (headers: Readonly<Record<string, string>>) => Promise<A>,
): Promise<A> => {
  const held = deps.held(action)
  try {
    return await request(held === null ? {} : { [REAUTH_PROOF_HEADER]: held })
  } catch (error) {
    if (!isProofRequired(error)) throw error
  }
  const ways = reauthWays(await deps.security())
  let current: ReauthRequest = {
    action,
    ways,
    way: ways[0]?._tag ?? "Password",
    withCode: false,
    refused: null,
  }
  try {
    for (;;) {
      const answer = await deps.prompt.ask(current)
      if (answer === null) throw new ReauthCancelled()
      if ("redirect" in answer) {
        try {
          return await deps.redirect(action)
        } catch (error) {
          const refused = refusalOf(error, { code: "" })
          current = { ...current, refused: refused === "wrong" ? "unavailable" : refused }
          continue
        }
      }
      const way: ReauthWay["_tag"] =
        "serverCode" in answer ? "ServerCode" : "password" in answer ? "Password" : "Code"
      let proof: string
      try {
        proof = await deps.reauthenticate({ action, ...answer })
      } catch (error) {
        const refused = refusalOf(error, answer)
        current = {
          ...current,
          refused,
          way: nextWay(refused, way, ways),
          // Once the provider wanted both, both stay asked for until the dialog closes.
          withCode: refused === "needs_code" || (current.withCode && way === "Password"),
        }
        continue
      }
      return await request({ [REAUTH_PROOF_HEADER]: proof })
    }
  } finally {
    deps.prompt.close()
  }
}

/** Where the action that left for the provider is remembered until the page comes back. */
const LEFT_FOR_KEY = "audit.reauthLeftFor"

/** Proofs the provider's redirect brought back, by action, each used once. */
const heldProofs = new Map<ReauthAction, string>()

/** What came back from confirming at the provider, for the interface to tell the person. */
export type ReauthReturn =
  | { readonly _tag: "Confirmed"; readonly action: ReauthAction }
  /** `reason`: `other_account`, `refused`, `expired`, `browser`, `session`, `changed`, … */
  | { readonly _tag: "Refused"; readonly reason: string }

/**
 * Reads the answer of a confirmation by redirect from the address the page came back to
 * (`#reauth=<proof>` or `#error=<reason>`), keeps the proof for the action that left, and takes
 * the fragment off the address. Null when this load is not such a return. Called once at start.
 */
export const takeReauthReturn = (): ReauthReturn | null => {
  let left: string | null = null
  try {
    left = sessionStorage.getItem(LEFT_FOR_KEY)
    sessionStorage.removeItem(LEFT_FOR_KEY)
  } catch {
    return null
  }
  const parsed = ReauthAction.literals.find((candidate) => candidate === left)
  if (parsed === undefined) return null
  const fragment = new URLSearchParams(window.location.hash.slice(1))
  const proof = fragment.get("reauth")
  const error = fragment.get("error")
  if (proof === null && error === null) return null
  history.replaceState(history.state, "", `${window.location.pathname}${window.location.search}`)
  if (proof === null) return { _tag: "Refused", reason: error ?? "refused" }
  heldProofs.set(parsed, proof)
  return { _tag: "Confirmed", action: parsed }
}

const liveDeps = (): ProofDeps => ({
  // Read when needed: an action that needs no proof runs before any dialog is registered.
  prompt: {
    ask: (request) =>
      prompt === null
        ? Promise.reject(new Error("No confirmation dialog is registered (setReauthPrompt)"))
        : prompt.ask(request),
    close: () => prompt?.close(),
  },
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
    try {
      sessionStorage.setItem(LEFT_FOR_KEY, action)
    } catch {
      // Without storage the proof that comes back is not used; the action asks again.
    }
    window.location.assign(started.url)
    return new Promise<never>(() => {})
  },
  held: (action) => {
    const proof = heldProofs.get(action) ?? null
    heldProofs.delete(action)
    return proof
  },
})

/** `withProofUsing` with the registered dialog and the live API. */
export const withProof = <A>(
  action: ReauthAction,
  request: (headers: Readonly<Record<string, string>>) => Promise<A>,
): Promise<A> => withProofUsing(liveDeps(), action, request)
