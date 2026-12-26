/**
 * Signing in, whatever the provider: core applies the per-address and per-account limits, asks the
 * active provider, resolves the identity it proves to a person (`resolveIdentity`), writes its own
 * session and records the attempt. A wrong password, an unknown address, a deactivated person and
 * an identity nobody is linked to all get the same answer, so the form reveals nothing.
 */
import { CurrentActor } from "@audit/domain/actor"
import type {
  CredentialsSignInInput,
  PasskeySignInInput,
  SecondFactorInput,
  SignInDescription,
  SignInResult,
} from "@audit/domain/auth/schema"
import { AuthUnavailable, RateLimited, Unauthorized, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { defaultWorkspaceSettings, policyRequiresTwoFactor } from "@audit/domain/identity/schema"
import { isPrivileged } from "@audit/domain/permissions"
import { Context, Effect, Layer, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { normalizeEmail } from "../identity/accounts.ts"
import { IdentityReads, IdentityStore } from "../identity/ports.ts"
import { makeResetRequestLimit, type ResetRequestLimit } from "../identity/reset-request-limit.ts"
import { issueSession } from "../identity/sessions.ts"
import { makeSignInLockout, type SignInLockout } from "../identity/signin-lockout.ts"
import { AppConfig } from "../shared/config.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { record } from "../trail.ts"
import { CLIENT_IP_HEADER, serializeCookie, stepCookieName } from "./cookies.ts"
import { type Refusal, resolveIdentity } from "./linking.ts"
import { AuthStore, type AuthStateRecord } from "./ports.ts"
import {
  type AuthProvider,
  AuthProviders,
  type ProvenIdentity,
  type SetCookies,
  type SignInStep,
} from "./provider.ts"
import { openSettings } from "./provider-settings.ts"
import { openSealedCookies, sealedCookie } from "./sealed-cookie.ts"
import { activeProvider } from "./state.ts"

/** The failure limits shared by every sign-in of this process. */
export class SignInGuard extends Context.Service<
  SignInGuard,
  { readonly lockout: SignInLockout; readonly resetRequests: ResetRequestLimit }
>()("@audit/application/SignInGuard") {
  static readonly layer = Layer.sync(SignInGuard, () => ({
    lockout: makeSignInLockout(),
    resetRequests: makeResetRequestLimit(),
  }))
}

/** Rate-limit buckets the server configures (`rateLimiterLayer`), keyed by client address. */
export const SIGN_IN_BUCKET = "signin"
export const SECOND_FACTOR_BUCKET = "second_factor"
export const PASSWORD_RESET_BUCKET = "password_reset"

/** The request a sign-in runs for: its session headers (client address set by the HTTP layer). */
export interface SignInRequest {
  readonly headers: Headers
}

/** A result and the cookies that go with it: core's session cookie and the provider's own. */
export interface Issued<A> {
  readonly value: A
  readonly setCookies: SetCookies
}

const SYSTEM = { _tag: "system", reason: "auth" } as const

export const CREDENTIALS_REFUSED = "The email or password is not correct"

/**
 * The key limits and lockouts count by: the client address, or for IPv6 its /64, which one
 * machine usually holds whole; counting single addresses there would let it spray from millions
 * of them, and lock an account out for everyone else.
 */
export const addressKey = (ip: string): string => {
  if (!ip.includes(":") || /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip)) return ip
  const [head = "", tail = ""] = ip.split("%")[0]!.toLowerCase().split("::")
  const left = head === "" ? [] : head.split(":")
  const right = tail === "" ? [] : tail.split(":")
  const groups = ip.includes("::")
    ? [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]
    : left
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`
}

const clientAddress = (request: SignInRequest) =>
  addressKey(request.headers.get(CLIENT_IP_HEADER) ?? "unknown")

/** A command input or output that never leaves the process, so it needs no codec. */
const opaque = <A>() => Schema.Any as unknown as Schema.Codec<A, A>

interface EstablishInput {
  readonly provider: AuthProvider
  readonly state: AuthStateRecord
  readonly identity: ProvenIdentity
  readonly headers: Headers
}

type Established =
  | {
      readonly _tag: "SignedIn"
      readonly userId: UserId
      readonly cookie: string
      readonly sessionId: string
    }
  | { readonly _tag: "Refused"; readonly reason: Refusal }

/**
 * Links the identity to a person and gives them a session, in one transaction; a refusal commits
 * its audit entry and creates nothing else.
 */
const establish = Command.make("auth.signed_in", {
  input: opaque<EstablishInput>(),
  output: opaque<Established>(),
  idempotent: false,
  authorize: () => Effect.void,
  run: ({ provider, state, identity, headers }) =>
    Effect.gen(function* () {
      const store = yield* AuthStore
      const refuse = (reason: Refusal) =>
        Effect.as(
          record({
            action: "auth.sign_in_failed",
            details: {
              provider: provider.id,
              issuer: identity.issuer,
              subject: identity.subject,
              email: identity.email,
              reason,
            },
          }),
          { _tag: "Refused", reason } as Established,
        )
      // Held until the session is written: a switch, an issuer change or a raised epoch either
      // waits for this sign-in or is seen by it, and then nothing of the old provider is written.
      const now = yield* store.shareState()
      if (
        now.provider !== provider.id ||
        now.digest !== state.digest ||
        now.epoch !== state.epoch ||
        now.issuer !== identity.issuer
      ) {
        return yield* refuse("switched")
      }
      const policy = yield* store.providerSettings(provider.id)
      const resolution = yield* resolveIdentity({ provider: provider.id, identity, policy })
      if (resolution._tag === "Refused") return yield* refuse(resolution.reason)
      const userId = resolution.userId
      // A revocation of this person (unlinking, "sign out everywhere", a reset) either finished
      // before this point, and is seen below, or waits for this transaction and ends its session.
      yield* store.lockPerson(userId)
      const link = yield* store.findLinkBySubject(provider.id, identity.issuer, identity.subject)
      if (link === undefined || link.userId !== userId) return yield* refuse("revoked")
      if (identity.sessionRef !== null && provider.sessionExists !== undefined) {
        const exists = yield* provider.sessionExists(identity.sessionRef).pipe(Effect.orDie)
        if (!exists) return yield* refuse("revoked")
      }
      const member = (yield* store.listCandidates()).find(
        (candidate) => candidate.userId === userId,
      )
      if (member === undefined || member.deactivatedAt !== null) {
        return yield* refuse("deactivated")
      }
      const issued = yield* issueSession({
        userId,
        scope: "full",
        provider: provider.id,
        issuer: identity.issuer,
        subject: identity.subject,
        sessionRef: identity.sessionRef,
        mfaAt: identity.mfaAt,
        epoch: state.epoch,
        revalidateEverySeconds: provider.revalidateEverySeconds,
        headers,
      })
      yield* record({
        action: "auth.signed_in",
        entityId: userId,
        entityType: "user",
        details: { provider: provider.id, secondFactor: identity.mfaAt !== null },
      }).pipe(Effect.provideService(CurrentActor, { _tag: "user", userId, role: member.role }))
      return {
        _tag: "SignedIn",
        userId,
        cookie: issued.cookie,
        sessionId: issued.session.id,
      } as Established
    }),
})

/**
 * An audit entry for a refused attempt that never reached a person: a wrong password, or a
 * redirect the provider refused (`issuer` and `reason` name which).
 */
const recordFailure = Command.make("auth.sign_in_failed", {
  input: Schema.Struct({
    provider: Schema.String,
    email: Schema.NullOr(Schema.String),
    issuer: Schema.optional(Schema.String),
    reason: Schema.optional(Schema.String),
  }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.void,
  run: (details) => record({ action: "auth.sign_in_failed", details }),
})

const failed = (provider: string, email: string | null) =>
  recordFailure.execute({ provider, email }).pipe(Effect.orDie)

/** Records a redirect sign-in the provider refused, which names nobody. */
export const redirectRefused = (provider: string, issuer: string, reason: string) =>
  recordFailure
    .execute({ provider, email: null, issuer, reason })
    .pipe(Effect.orDie, Effect.provideService(CurrentActor, SYSTEM))

/**
 * The person behind a provider's answer, as a session. Shared by every way of signing in: the
 * credentials form, a passkey, a second step and a redirect's callback.
 */
export const finishSignIn = (
  provider: AuthProvider,
  state: AuthStateRecord,
  identity: ProvenIdentity,
  request: SignInRequest,
  providerCookies: SetCookies,
) =>
  Effect.gen(function* () {
    const established = yield* establish
      .execute({ provider, state, identity, headers: request.headers })
      .pipe(Effect.orDie)
    if (established._tag === "Refused") {
      // The provider's own session behind a refused sign-in must not outlive it.
      if (identity.sessionRef !== null && provider.endSession !== undefined) {
        yield* provider
          .endSession(identity.sessionRef, yield* openSettings(provider.id, state.settings))
          .pipe(Effect.ignore)
      }
      return established
    }
    return {
      ...established,
      setCookies: [...providerCookies, established.cookie],
    }
  }).pipe(Effect.provideService(CurrentActor, SYSTEM))

/** Whether the workspace asks this person for a second factor (the "admins" or "everyone" policy). */
const needsSecondFactor = (userId: UserId) =>
  Effect.gen(function* () {
    const settings =
      (yield* (yield* IdentityReads).findWorkspaceSettings()) ?? defaultWorkspaceSettings
    const rights = yield* (yield* Authz).rights(userId)
    return policyRequiresTwoFactor(
      settings.twoFactorPolicy,
      rights !== null && isPrivileged(rights),
    )
  })

/** How long a second step stays open after the password. */
const STEP_SECONDS = 600
const STEP_PURPOSE = "auth-step"

/**
 * A pending second step: the provider's state, the account whose password was right, and the
 * epoch and settings it began under. Ending every session or changing the settings ends it too.
 */
interface PendingStep {
  readonly provider: string
  readonly state: string
  readonly email: string
  readonly until: number
  readonly epoch: number
  readonly digest: string
}

/** The second step this browser is in, from core's sealed cookie; null when none is open. */
const pendingStep = (request: SignInRequest, state: AuthStateRecord) =>
  Effect.gen(function* () {
    const url = (yield* AppConfig).url
    const steps = yield* openSealedCookies<PendingStep>(
      request.headers,
      stepCookieName(url),
      STEP_PURPOSE,
    )
    return (
      steps.find(
        (step) =>
          step.provider === state.provider &&
          step.epoch === state.epoch &&
          step.digest === state.digest &&
          step.until > Date.now(),
      ) ?? null
    )
  })

/**
 * Who an attempt was for, when core knows: the address typed with a password, or the account a
 * second step was opened for. A wrong code counts against that account, wherever it comes from.
 */
type Attempt = { readonly email: string; readonly by: "password" | "code" } | null

/** Takes a provider's step to a result, or to the uniform refusal. */
const completeStep = (
  provider: AuthProvider,
  state: AuthStateRecord,
  step: SignInStep,
  request: SignInRequest,
  attempt: Attempt,
) =>
  Effect.gen(function* () {
    const guard = yield* SignInGuard
    const ip = clientAddress(request)
    const url = (yield* AppConfig).url
    if (step._tag === "SecondFactor") {
      if (attempt?.by !== "password") {
        return yield* new AuthUnavailable({ message: "The sign-in provider asked for no password" })
      }
      const pending: PendingStep = {
        provider: provider.id,
        state: step.state,
        email: normalizeEmail(attempt.email),
        until: Date.now() + STEP_SECONDS * 1000,
        epoch: state.epoch,
        digest: state.digest,
      }
      const issued: Issued<SignInResult> = {
        value: { _tag: "SecondFactor", methods: step.methods },
        setCookies: [yield* sealedCookie(stepCookieName(url), STEP_PURPOSE, pending, STEP_SECONDS)],
      }
      return issued
    }
    if (step._tag === "Limited") {
      return yield* new RateLimited({ retryAfterSeconds: step.retryAfterSeconds })
    }
    if (step._tag === "Invalid") {
      if (attempt?.by === "password") guard.lockout.recordFailure(attempt.email, ip)
      if (attempt?.by === "code") guard.lockout.recordWrongCode(attempt.email)
      yield* failed(provider.id, attempt?.email ?? null).pipe(
        Effect.provideService(CurrentActor, SYSTEM),
      )
      return yield* new Unauthorized({ message: CREDENTIALS_REFUSED })
    }
    const stepCookies =
      attempt?.by === "code" ? [serializeCookie(url, stepCookieName(url), "", 0)] : []
    const issued = yield* signInAs(provider, state, step.identity, request, [
      ...step.setCookies,
      ...stepCookies,
    ])
    if (issued === null) {
      if (attempt !== null) guard.lockout.recordFailure(attempt.email, ip)
      return yield* new Unauthorized({ message: CREDENTIALS_REFUSED })
    }
    if (attempt !== null) guard.lockout.recordSuccess(attempt.email, ip)
    return issued
  })

/**
 * A session for `identity`, as the sign-in answer; null when it is refused (answered like a wrong
 * password by the caller). A switch meanwhile is unavailable.
 */
export const signInAs = (
  provider: AuthProvider,
  state: AuthStateRecord,
  identity: ProvenIdentity,
  request: SignInRequest,
  setCookies: SetCookies,
) =>
  Effect.gen(function* () {
    const finished = yield* finishSignIn(provider, state, identity, request, setCookies)
    if (finished._tag === "Refused" && finished.reason === "switched") {
      return yield* new AuthUnavailable({
        message: "The sign-in provider changed while signing in; sign in again",
      })
    }
    if (finished._tag === "Refused") return null
    // What the new session may open; `Sessions` decides the same way on every request.
    const satisfied =
      identity.mfaAt !== null ||
      (yield* (yield* AuthStore).providerSettings(provider.id)).mfaByProvider
    const issued: Issued<SignInResult> = {
      value: {
        _tag: "SignedIn",
        userId: finished.userId,
        twoFactorRequired: !satisfied && (yield* needsSecondFactor(finished.userId)),
      },
      setCookies: finished.setCookies,
    }
    return issued
  })

const unsupported = (what: string) =>
  new ValidationError({ message: `The sign-in provider does not offer ${what}`, field: "method" })

/** How the sign-in page looks right now. */
export const describeSignIn = Effect.gen(function* () {
  const providers = yield* AuthProviders
  const store = yield* AuthStore
  const state = yield* store.state()
  const provider = providers.get(state.provider)
  if (providers.recoveryMode || provider === undefined) {
    return {
      provider: state.provider,
      label: provider?.label ?? state.provider,
      status: providers.recoveryMode ? "recovery" : "unavailable",
      methods: [],
      secondFactor: [],
    } satisfies SignInDescription
  }
  const described = provider.describe(yield* openSettings(provider.id, state.settings))
  return {
    provider: provider.id,
    label: provider.label,
    status: "ready",
    methods: described.methods,
    secondFactor: described.secondFactor,
  } satisfies SignInDescription
})

export const signInWithCredentials = (input: CredentialsSignInInput, request: SignInRequest) =>
  Effect.gen(function* () {
    const guard = yield* SignInGuard
    const limiter = yield* RateLimiter
    const ip = clientAddress(request)
    yield* limiter.check(SIGN_IN_BUCKET, ip)
    const locked = guard.lockout.lockedFor(input.email, ip)
    if (locked !== null) return yield* new RateLimited({ retryAfterSeconds: locked })
    const { provider, state, settings } = yield* activeProvider
    if (provider.signInCredentials === undefined) return yield* unsupported("a password form")
    const step = yield* provider.signInCredentials(
      { email: input.email, password: input.password },
      settings,
      request,
    )
    const attempt: Attempt = { email: input.email, by: "password" }
    // A second step would tell a right password from a wrong one: for someone this app would not
    // sign in after it, it is answered (and counted, and recorded) as a wrong password.
    if (
      step._tag === "SecondFactor" &&
      !(yield* mayContinue(provider.id, state, input.email, step.subject))
    ) {
      return yield* completeStep(provider, state, { _tag: "Invalid" }, request, attempt)
    }
    return yield* completeStep(provider, state, step, request, attempt)
  })

/**
 * Whether the person whose password opened a second step is someone this app could sign in after
 * it. By the provider's subject when it gave one: its link (confirmed, to an active account), or,
 * unlinked and never unlinked by anyone, an active account for the address typed that linking by
 * email could reach, or an open invite for it. Without a subject (a provider that cannot tell
 * before the step) by the address alone: a deactivated account there refuses, anything else goes
 * on and is decided after the step.
 */
const mayContinue = (
  provider: string,
  state: AuthStateRecord,
  typed: string,
  subject: string | null,
) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    if (subject !== null) {
      const link = yield* store.findLinkBySubject(provider, state.issuer, subject)
      if (link !== undefined) {
        const person = (yield* store.listCandidates()).find(
          (candidate) => candidate.userId === link.userId,
        )
        return link.confirmedAt !== null && person !== undefined && person.deactivatedAt === null
      }
      if (yield* store.linkRemoved(provider, state.issuer, subject)) return false
    }
    const email = normalizeEmail(typed)
    const member = yield* store.findCandidateByEmail(email)
    if (subject === null) return member === undefined || member.deactivatedAt === null
    if (member !== undefined) {
      return (
        member.deactivatedAt === null &&
        (yield* store.providerSettings(provider)).linkByEmail &&
        (yield* store.findLinkByUser(provider, state.issuer, member.userId)) === undefined
      )
    }
    return (yield* (yield* IdentityStore).lockActiveInviteByEmail(email)) !== undefined
  })

/**
 * A code for the step the password opened. Its account comes from core's sealed step, not from
 * the request, so wrong codes from any number of addresses all count against it.
 */
export const signInSecondFactor = (input: SecondFactorInput, request: SignInRequest) =>
  Effect.gen(function* () {
    const limiter = yield* RateLimiter
    const guard = yield* SignInGuard
    const ip = clientAddress(request)
    yield* limiter.check(SECOND_FACTOR_BUCKET, ip)
    const { provider, state, settings } = yield* activeProvider
    if (provider.secondFactor === undefined) return yield* unsupported("a second step")
    const pending = yield* pendingStep(request, state)
    if (pending === null) {
      return yield* completeStep(provider, state, { _tag: "Invalid" }, request, null)
    }
    const locked = guard.lockout.lockedFor(pending.email, ip)
    if (locked !== null) return yield* new RateLimited({ retryAfterSeconds: locked })
    const step = yield* provider.secondFactor(
      {
        method: input.method,
        code: input.code,
        trustDevice: input.trustDevice === true,
        state: pending.state,
      },
      request,
      settings,
    )
    return yield* completeStep(provider, state, step, request, {
      email: pending.email,
      by: "code",
    })
  })

export const passkeyOptions = (request: SignInRequest) =>
  Effect.gen(function* () {
    const { provider } = yield* activeProvider
    if (provider.passkeyOptions === undefined) return yield* unsupported("passkeys")
    const options = yield* provider.passkeyOptions(request)
    return { value: options.options, setCookies: options.setCookies } satisfies Issued<unknown>
  })

export const signInWithPasskey = (input: PasskeySignInInput, request: SignInRequest) =>
  Effect.gen(function* () {
    const limiter = yield* RateLimiter
    yield* limiter.check(SIGN_IN_BUCKET, clientAddress(request))
    const { provider, state } = yield* activeProvider
    if (provider.signInPasskey === undefined) return yield* unsupported("passkeys")
    const step = yield* provider.signInPasskey(input.response, request)
    return yield* completeStep(provider, state, step, request, null)
  })

/** Asks for a reset link; the answer never says whether the address has an account. */
export const requestPasswordReset = (email: string, request: SignInRequest) =>
  Effect.gen(function* () {
    const limiter = yield* RateLimiter
    const guard = yield* SignInGuard
    yield* limiter.check(PASSWORD_RESET_BUCKET, clientAddress(request))
    if (!guard.resetRequests.allow(email)) {
      return yield* new RateLimited({ retryAfterSeconds: 3600 })
    }
    const { provider, settings } = yield* activeProvider
    if (provider.requestPasswordReset === undefined) return yield* unsupported("password resets")
    yield* provider.requestPasswordReset(email, request, settings)
  })

export type SignInFailure = Unauthorized | RateLimited | AuthUnavailable | ValidationError
