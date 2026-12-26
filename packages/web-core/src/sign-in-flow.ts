/**
 * The sign-in page's logic without a framework: which ways to offer (from the active provider's
 * description), the second step, the redirect, and what each refusal means. The screen draws
 * `state` and calls the transitions; it decides nothing.
 *
 * A provider that is down answers 503: that is "unavailable", never "wrong password", and the
 * page offers to try again rather than to fix the input.
 */
import type {
  RedirectContinue,
  SecondFactorMethod,
  SignInDescription,
  SignInMethod,
  SignInResult,
} from "@audit/domain/auth/schema"
import type { LocalizedText } from "@audit/domain/components/manifest"
import { ApiError, callApi } from "./api.ts"

/** Why the last attempt did not sign in. */
export type SignInProblem =
  /** Wrong credentials, unknown address, deactivated account: always the same answer. */
  | { readonly _tag: "Refused" }
  | { readonly _tag: "RateLimited"; readonly retryAfterSeconds: number }
  /** The redirect came back with an error (`/sign-in?error=…`). */
  | { readonly _tag: "Redirect"; readonly reason: string }
  | { readonly _tag: "Network" }

export type SignInState =
  | { readonly _tag: "Loading" }
  /** Pick a way to sign in; `problem` explains the previous attempt. */
  | {
      readonly _tag: "Choose"
      /** The provider's name, one per locale or one for all: the screen picks the reader's. */
      readonly label: LocalizedText
      readonly methods: ReadonlyArray<SignInMethod>
      readonly busy: boolean
      readonly problem: SignInProblem | null
    }
  | {
      readonly _tag: "SecondStep"
      readonly methods: ReadonlyArray<SecondFactorMethod>
      readonly busy: boolean
      readonly problem: SignInProblem | null
    }
  /**
   * A session the browser already held came back: whom it signs in as, which the person confirms
   * ("Continue as …") or declines. Someone else may have set it, so nothing happens without a yes.
   */
  | {
      readonly _tag: "Continue"
      /** The provider's name, as in `Choose`. */
      readonly label: LocalizedText
      readonly email: string | null
      readonly name: string | null
      readonly busy: boolean
      readonly problem: SignInProblem | null
    }
  /** The browser is on its way to the provider. */
  | { readonly _tag: "Redirecting"; readonly label: LocalizedText }
  /** The provider is not loaded or not answering: try again later. */
  | { readonly _tag: "Unavailable" }
  /** The server runs in recovery mode: only the owner's link printed on the server signs in. */
  | { readonly _tag: "Recovery" }
  | {
      readonly _tag: "SignedIn"
      readonly userId: string
      /** Only the person's own settings open until they add a second factor. */
      readonly twoFactorRequired: boolean
      /** Where a confirmed "Continue as …" was headed; null: where the page was asked to go. */
      readonly returnTo: string | null
    }

export interface SignInDeps {
  readonly describe: () => Promise<SignInDescription>
  readonly credentials: (input: { email: string; password: string }) => Promise<SignInResult>
  readonly secondFactor: (input: {
    method: SecondFactorMethod
    code: string
    trustDevice: boolean
  }) => Promise<SignInResult>
  readonly passkeyOptions: () => Promise<unknown>
  /** The browser's WebAuthn assertion for `options` (`navigator.credentials.get`); null: cancelled. */
  readonly assert: (options: unknown) => Promise<unknown | null>
  readonly passkey: (response: unknown) => Promise<SignInResult>
  readonly redirectStart: (returnTo: string | undefined) => Promise<{ url: string }>
  readonly continueShow: () => Promise<RedirectContinue>
  readonly continueConfirm: () => Promise<SignInResult>
  readonly continueDecline: () => Promise<void>
  readonly navigate: (url: string) => void
}

export interface SignInFlow {
  readonly state: () => SignInState
  /**
   * Loads the description; `redirectError` is the `error` query of a redirect that came back, and
   * `continuing` its `continue` query (a session the browser held, waiting for a yes).
   */
  readonly start: (redirectError?: string | null, continuing?: boolean) => Promise<void>
  readonly credentials: (email: string, password: string) => Promise<void>
  readonly secondFactor: (
    method: SecondFactorMethod,
    code: string,
    trustDevice: boolean,
  ) => Promise<void>
  readonly passkey: () => Promise<void>
  readonly redirect: (returnTo?: string) => Promise<void>
  /** Yes to "Continue as …": signs in and goes where the redirect was to end. */
  readonly continueAs: () => Promise<void>
  /** No to "Continue as …": back to the ways to sign in. */
  readonly decline: () => Promise<void>
  /** Back to the ways to sign in, from the second step. */
  readonly back: () => void
}

/** "Continue as …" was confirmed after the session it offered had lapsed. */
class ContinueExpired extends Error {}

const problemOf = (error: unknown): SignInProblem | "unavailable" => {
  if (error instanceof ContinueExpired) return { _tag: "Redirect", reason: "expired" }
  if (!(error instanceof ApiError)) return { _tag: "Network" }
  if (error._tag === "AuthUnavailable") return "unavailable"
  if (error._tag === "RateLimited") {
    const detail = error.detail
    const seconds =
      typeof detail === "object" && detail !== null && "retryAfterSeconds" in detail
        ? Number(detail.retryAfterSeconds)
        : 60
    return { _tag: "RateLimited", retryAfterSeconds: Number.isFinite(seconds) ? seconds : 60 }
  }
  if (error._tag === "RequestError" || error._tag === "ResponseError") return { _tag: "Network" }
  return { _tag: "Refused" }
}

export const createSignInFlow = (
  deps: SignInDeps,
  onChange: (state: SignInState) => void,
): SignInFlow => {
  let state: SignInState = { _tag: "Loading" }
  let description: SignInDescription | null = null
  const set = (next: SignInState) => {
    state = next
    onChange(next)
  }
  const choose = (problem: SignInProblem | null, busy = false) => {
    if (description === null) return set({ _tag: "Loading" })
    set({ _tag: "Choose", label: description.label, methods: description.methods, busy, problem })
  }
  const busy = () => {
    if (state._tag === "Choose" || state._tag === "SecondStep" || state._tag === "Continue") {
      set({ ...state, busy: true })
    }
  }
  /** Where a confirmed "Continue as …" goes once signed in. */
  let continueTo: string | null = null
  /** Where an answer leads, and where a refusal leaves the person. */
  const settle = async (attempt: Promise<SignInResult>, from: "Choose" | "SecondStep") => {
    try {
      const result = await attempt
      if (result._tag === "SecondFactor") {
        set({ _tag: "SecondStep", methods: result.methods, busy: false, problem: null })
      } else {
        set({
          _tag: "SignedIn",
          userId: result.userId,
          twoFactorRequired: result.twoFactorRequired,
          returnTo: continueTo,
        })
      }
    } catch (error) {
      const problem = problemOf(error)
      if (problem === "unavailable") return set({ _tag: "Unavailable" })
      if (from === "SecondStep" && state._tag === "SecondStep") {
        return set({ ...state, busy: false, problem })
      }
      choose(problem)
    }
  }

  return {
    state: () => state,
    start: async (redirectError, continuing) => {
      set({ _tag: "Loading" })
      try {
        description = await deps.describe()
      } catch (error) {
        const problem = problemOf(error)
        return problem === "unavailable" ? set({ _tag: "Unavailable" }) : choose(problem)
      }
      if (description.status === "recovery") return set({ _tag: "Recovery" })
      if (description.status === "unavailable") return set({ _tag: "Unavailable" })
      if (redirectError === "unavailable") return set({ _tag: "Unavailable" })
      if (continuing === true) {
        try {
          const pending = await deps.continueShow()
          continueTo = pending.returnTo
          return set({
            _tag: "Continue",
            label: description.label,
            email: pending.email,
            name: pending.name,
            busy: false,
            problem: null,
          })
        } catch (error) {
          const problem = problemOf(
            error instanceof ApiError && error._tag === "Unauthorized"
              ? new ContinueExpired()
              : error,
          )
          return problem === "unavailable" ? set({ _tag: "Unavailable" }) : choose(problem)
        }
      }
      choose(
        redirectError === undefined || redirectError === null
          ? null
          : { _tag: "Redirect", reason: redirectError },
      )
    },
    credentials: async (email, password) => {
      busy()
      await settle(deps.credentials({ email, password }), "Choose")
    },
    secondFactor: async (method, code, trustDevice) => {
      busy()
      await settle(deps.secondFactor({ method, code, trustDevice }), "SecondStep")
    },
    passkey: async () => {
      busy()
      try {
        const options = await deps.passkeyOptions()
        const response = await deps.assert(options)
        // Cancelled in the browser's own dialog: back where the person was, nothing wrong.
        if (response === null) return choose(null)
        await settle(deps.passkey(response), "Choose")
      } catch (error) {
        const problem = problemOf(error)
        return problem === "unavailable" ? set({ _tag: "Unavailable" }) : choose(problem)
      }
    },
    redirect: async (returnTo) => {
      busy()
      try {
        const started = await deps.redirectStart(returnTo)
        set({ _tag: "Redirecting", label: description?.label ?? "" })
        deps.navigate(started.url)
      } catch (error) {
        const problem = problemOf(error)
        return problem === "unavailable" ? set({ _tag: "Unavailable" }) : choose(problem)
      }
    },
    continueAs: async () => {
      busy()
      await settle(
        deps.continueConfirm().catch((error: unknown) => {
          // Nothing left to continue with (it lasts minutes, and settings may have changed).
          throw error instanceof ApiError && error._tag === "Unauthorized"
            ? new ContinueExpired()
            : error
        }),
        "Choose",
      )
    },
    decline: async () => {
      busy()
      await deps.continueDecline().catch(() => undefined)
      choose(null)
    },
    back: () => choose(null),
  }
}

/** The flow over the live API and the browser's WebAuthn. */
export const liveSignInDeps = (): SignInDeps => ({
  describe: () => callApi((api) => api.auth.provider()),
  credentials: (payload) => callApi((api) => api.auth.signIn({ payload })),
  secondFactor: (payload) => callApi((api) => api.auth.secondFactor({ payload })),
  passkeyOptions: () => callApi((api) => api.auth.passkeyOptions()),
  assert: async (options) => {
    const parse = (
      PublicKeyCredential as unknown as {
        parseRequestOptionsFromJSON: (json: unknown) => PublicKeyCredentialRequestOptions
      }
    ).parseRequestOptionsFromJSON
    const credential = await navigator.credentials
      .get({ publicKey: parse(options) })
      .catch(() => null)
    return credential === null ? null : (credential as PublicKeyCredential).toJSON()
  },
  passkey: (response) => callApi((api) => api.auth.passkey({ payload: { response } })),
  redirectStart: (returnTo) =>
    callApi((api) =>
      api.auth.redirectStart({
        payload: { purpose: "sign_in", ...(returnTo === undefined ? {} : { returnTo }) },
      }),
    ),
  continueShow: () => callApi((api) => api.auth.redirectContinueShow()),
  continueConfirm: () => callApi((api) => api.auth.redirectContinue()),
  continueDecline: () => callApi((api) => api.auth.redirectContinueDecline()),
  navigate: (url) => window.location.assign(url),
})
