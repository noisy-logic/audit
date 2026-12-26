/**
 * Sign-in through a redirect to the provider and back, for every provider that offers it.
 *
 * - The flow starts with a same-origin POST that answers the provider's URL, so no cross-site page
 *   can start one in the person's name.
 * - `state` is random, stored hashed, used once, valid ten minutes, and bound to a pre-login cookie
 *   of this browser, the provider, the auth epoch and the purpose (sign in, reauthenticate, test).
 *   A callback from another browser, a replayed one or one from before a switch is refused.
 * - PKCE (S256) and a nonce go to the provider, which checks the token it gets back against them.
 * - The callback is a query-mode GET; `returnTo` is a path inside the app.
 */
import type {
  ReauthAction,
  RedirectPurpose,
  RedirectStartInput,
  RedirectStarted,
} from "@audit/domain/auth/schema"
import { Forbidden, ValidationError } from "@audit/domain/errors"
import { LocalPath } from "@audit/domain/auth/schema"
import { Effect, Schema } from "effect"
import type { UserId } from "@audit/domain/ids"
import { createHash } from "node:crypto"
import { AppConfig } from "../shared/config.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { generateToken, sha256Hex } from "../shared/tokens.ts"
import { CLIENT_IP_HEADER, cookieValues, flowCookieName, serializeCookie } from "./cookies.ts"
import { AuthStore } from "./ports.ts"
import { type AuthProvider, AuthProviders, type ProvenIdentity } from "./provider.ts"
import { issueProof } from "./reauth.ts"
import {
  addressKey,
  finishSignIn,
  type Issued,
  SIGN_IN_BUCKET,
  type SignInRequest,
} from "./sign-in.ts"
import { openSettings } from "./provider-settings.ts"
import { activeProvider, configDigest } from "./state.ts"
import { recordTest } from "./switching.ts"

const FLOW_SECONDS = 600

export const REDIRECT_CALLBACK_PATH = "/api/auth/redirect/callback"

/** The signed-in person a reauthentication or test flow belongs to. */
export interface FlowOwner {
  readonly userId: UserId
  readonly sessionId: string
  readonly role: string
}

const isLocalPath = Schema.is(LocalPath)

const pkceChallenge = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url")

interface FlowData {
  readonly provider: string
  readonly purpose: RedirectPurpose
  readonly nonce: string
  readonly codeVerifier: string
  readonly returnTo: string
  readonly browser: string
  readonly digest: string
  readonly issuer: string
  readonly action: ReauthAction | null
}

/** The provider a flow signs in with and the configuration it uses. */
const flowProvider = (purpose: RedirectPurpose, testing: string | undefined) =>
  Effect.gen(function* () {
    if (purpose !== "test") {
      const { provider, state, settings } = yield* activeProvider
      return { provider, settings, issuer: state.issuer, digest: state.digest }
    }
    const provider = testing === undefined ? undefined : (yield* AuthProviders).get(testing)
    if (provider === undefined) {
      return yield* new ValidationError({ message: "No such sign-in provider", field: "provider" })
    }
    const draft = yield* (yield* AuthStore).providerSettings(provider.id)
    const configured = yield* provider.configure(yield* openSettings(provider.id, draft.settings))
    return {
      provider,
      settings: configured.settings,
      issuer: configured.issuer,
      digest: configDigest(provider.id, configured.issuer, configured.settings),
    }
  })

/**
 * Starts a redirect. Reauthentication and tests belong to the signed-in person (`owner`); a test is
 * the owner's alone.
 */
export const startRedirect = (
  input: RedirectStartInput,
  request: SignInRequest,
  owner: FlowOwner | null,
) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const store = yield* AuthStore
    // Each start stores a flow: counted like sign-ins, so nobody fills the table anonymously.
    yield* (yield* RateLimiter).check(
      SIGN_IN_BUCKET,
      addressKey(request.headers.get(CLIENT_IP_HEADER) ?? "unknown"),
    )
    if (input.purpose !== "sign_in" && owner === null) {
      return yield* new Forbidden({ action: "auth.redirect", message: "Sign in first" })
    }
    if (input.purpose === "test" && owner?.role !== "owner") {
      return yield* new Forbidden({
        action: "auth.redirect",
        message: "Only the owner tests a sign-in provider",
      })
    }
    if (input.purpose === "reauthenticate" && input.action === undefined) {
      return yield* new ValidationError({ message: "Name the action to confirm", field: "action" })
    }
    const { provider, settings, issuer, digest } = yield* flowProvider(
      input.purpose,
      input.provider,
    )
    if (provider.redirect === undefined) {
      return yield* new ValidationError({
        message: "This sign-in provider has no redirect sign-in",
        field: "provider",
      })
    }
    const state = generateToken()
    const nonce = generateToken()
    const codeVerifier = generateToken(48)
    const browser = generateToken()
    const data: FlowData = {
      provider: provider.id,
      purpose: input.purpose,
      nonce,
      codeVerifier,
      returnTo: input.returnTo ?? "/",
      browser: sha256Hex(browser),
      digest,
      issuer,
      action: input.action ?? null,
    }
    yield* store.insertToken({
      kind: "flow",
      tokenHash: sha256Hex(state),
      userId: owner?.userId ?? null,
      sessionId: owner?.sessionId ?? null,
      data: { ...data },
      authEpoch: (yield* store.state()).epoch,
      expiresAt: new Date(Date.now() + FLOW_SECONDS * 1000),
    })
    const url = yield* provider.redirect.authorizationUrl({
      settings,
      redirectUri: new URL(REDIRECT_CALLBACK_PATH, config.url).toString(),
      state,
      nonce,
      codeChallenge: pkceChallenge(codeVerifier),
      forceLogin: input.purpose !== "sign_in",
    })
    return {
      value: { url },
      setCookies: [serializeCookie(config.url, flowCookieName(config.url), browser, FLOW_SECONDS)],
    } satisfies Issued<RedirectStarted>
  })

/** Where the browser goes after the callback, and the cookies it gets. */
export interface CallbackOutcome {
  readonly location: string
  readonly setCookies: ReadonlyArray<string>
}

const withFragment = (path: string, fragment: Record<string, string>) =>
  `${path}#${new URLSearchParams(fragment).toString()}`

/**
 * Finishes a redirect. `current` is the session the callback request carries, if any: a
 * reauthentication or test must come back to the session that started it.
 */
export const finishRedirect = (
  query: URLSearchParams,
  request: SignInRequest,
  current: FlowOwner | null,
) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const store = yield* AuthStore
    const providers = yield* AuthProviders
    const clearFlow = serializeCookie(config.url, flowCookieName(config.url), "", 0)
    const fail = (path: string, error: string): CallbackOutcome => ({
      location: path === "/sign-in" ? `/sign-in?error=${error}` : withFragment(path, { error }),
      setCookies: [clearFlow],
    })
    const stateParam = query.get("state")
    const flow =
      stateParam === null
        ? undefined
        : yield* store.consumeToken("flow", sha256Hex(stateParam), new Date())
    if (flow === undefined) return fail("/sign-in", "expired")
    const data = flow.data as unknown as FlowData
    const back = isLocalPath(data.returnTo) ? data.returnTo : "/"
    const failBack = (error: string) => fail(data.purpose === "sign_in" ? "/sign-in" : back, error)
    const browsers = cookieValues(request.headers, flowCookieName(config.url)).map(sha256Hex)
    if (!browsers.includes(data.browser)) return failBack("browser")
    const auth = yield* store.state()
    if (flow.authEpoch !== auth.epoch) return failBack("expired")
    if (
      data.purpose !== "sign_in" &&
      (current === null || current.sessionId !== flow.sessionId || current.userId !== flow.userId)
    ) {
      return failBack("session")
    }
    const provider: AuthProvider | undefined = providers.get(data.provider)
    if (provider?.redirect === undefined) return failBack("unavailable")
    const { settings, digest } = yield* flowProvider(data.purpose, data.provider)
    if (digest !== data.digest) return failBack("changed")
    const identity: ProvenIdentity | null = yield* provider.redirect.callback({
      settings,
      redirectUri: new URL(REDIRECT_CALLBACK_PATH, config.url).toString(),
      query,
      nonce: data.nonce,
      codeVerifier: data.codeVerifier,
      authenticatedAfter: data.purpose === "reauthenticate" ? flow.createdAt : null,
      request,
    })
    if (identity === null || identity.issuer !== data.issuer) return failBack("refused")

    if (data.purpose === "sign_in") {
      // The state the flow was checked against before the provider answered: a switch since then
      // refuses the sign-in (`establish`).
      const finished = yield* finishSignIn(provider, auth, identity, request, [])
      if (finished._tag === "Refused") return fail("/sign-in", finished.reason)
      return {
        location: back,
        setCookies: [...finished.setCookies, clearFlow],
      } satisfies CallbackOutcome
    }
    const owner = current as FlowOwner
    if (data.purpose === "reauthenticate") {
      const session = yield* store.findSessionById(owner.sessionId)
      if (
        session === undefined ||
        session.provider !== provider.id ||
        session.issuer !== identity.issuer ||
        session.subject !== identity.subject
      ) {
        return failBack("other_account")
      }
      const issued = yield* issueProof({
        userId: owner.userId,
        sessionId: owner.sessionId,
        action: data.action ?? "auth.settings",
        epoch: auth.epoch,
      })
      return {
        location: withFragment(back, { reauth: issued.proof }),
        setCookies: [clearFlow],
      } satisfies CallbackOutcome
    }
    const tested = yield* recordTest({
      provider,
      digest: data.digest,
      settings,
      identity,
      owner: { userId: owner.userId, sessionId: owner.sessionId },
      passwordHash: null,
    })
    if (tested !== null) return failBack(tested)
    return { location: withFragment(back, { test: "ok" }), setCookies: [clearFlow] }
  })
