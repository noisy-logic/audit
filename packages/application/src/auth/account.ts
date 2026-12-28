/**
 * The signed-in person's own side of signing in: their sessions, signing out, what the active
 * provider lets them manage themselves (and the provider's own pages for it), password resets, and
 * the owner's recovery link.
 */
import { CurrentActor } from "@audit/domain/actor"
import {
  BUILTIN_ISSUER,
  BUILTIN_PROVIDER,
  type OwnSecurity,
  type PasswordResetInput,
  type ReauthMethod,
  type SessionInfo,
  type SignedOut,
} from "@audit/domain/auth/schema"
import { NotFound, Unauthorized, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Effect, Schema } from "effect"
import { assertPasswordAllowed } from "../admin/passwords.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { clearSessionCookie, CurrentSession, issueSession, Sessions } from "../identity/sessions.ts"
import { AppConfig } from "../shared/config.ts"
import { generateToken, sha256Hex } from "../shared/tokens.ts"
import { emit, record } from "../trail.ts"
import { AuthStore } from "./ports.ts"
import { AuthProviders } from "./provider.ts"
import { countRefusedPassword, passwordGuessesLeft } from "./reauth.ts"
import { activeProvider, settingsIfActive } from "./state.ts"
import { cookieValues, sessionCookieName } from "./cookies.ts"
import type { Issued, SignInRequest } from "./sign-in.ts"

const RECOVERY_LINK_MS = 15 * 60_000

/** The path a recovery link opens; the token follows it. */
export const RECOVERY_PATH = "/api/auth/recover/"

const sessionsChanged = (userId: UserId) =>
  emit({
    _tag: "SessionsEnded",
    userIds: [userId],
    entityId: null,
    projectId: null,
    actorId: userId,
    version: null,
  })

type Ended = ReadonlyArray<{ readonly provider: string; readonly ref: string | null }>

/** A command output that never leaves the process. */
const EndedSessions = Schema.Any as unknown as Schema.Codec<Ended, Ended>

/**
 * Ends the provider's own sessions behind core's ended ones, as far as it can. Runs after the
 * command committed: a provider may be remote, and the built-in one writes on its own connection.
 */
const endProviderSessions = (ended: Ended) =>
  Effect.gen(function* () {
    const providers = yield* AuthProviders
    for (const { provider, ref } of ended) {
      const end = providers.get(provider)?.endSession
      if (ref !== null && end !== undefined) {
        yield* end(ref, yield* settingsIfActive(provider)).pipe(Effect.ignore)
      }
    }
  })

/**
 * Where this browser goes after its sign-out to end the provider's own session too, if the
 * provider that signed it in is still the active one and offers a page for it.
 */
const providerSignOutPage = (ended: Ended) =>
  Effect.gen(function* () {
    const providers = yield* AuthProviders
    const returnTo = new URL("/sign-in", (yield* AppConfig).url).toString()
    for (const { provider, ref } of ended) {
      const page = providers.get(provider)?.signOutUrl
      if (ref === null || page === undefined) continue
      const settings = yield* settingsIfActive(provider)
      if (settings === null) continue
      const location = yield* page(ref, settings, returnTo).pipe(Effect.orElseSucceed(() => null))
      if (location !== null) return location
    }
    return null
  })

export const listOwnSessions = Effect.gen(function* () {
  const userId = yield* currentUser("auth.sessions")
  const current = yield* CurrentSession
  const sessions = yield* (yield* AuthStore).listSessions(userId, new Date())
  return sessions.map((session): SessionInfo => ({
    id: session.id,
    current: session.id === current.id,
    provider: session.provider,
    scope: session.scope,
    createdAt: session.createdAt,
    lastSeenAt: session.lastSeenAt,
    ipAddress: session.ipAddress,
    userAgent: session.userAgent,
    secondFactor: session.mfaAt !== null,
  }))
})

const revokeOne = Command.make("auth.session_revoked", {
  input: Schema.String,
  output: EndedSessions,
  idempotent: false,
  authorize: () => Effect.void,
  run: (sessionId) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("auth.session_revoked")
      const store = yield* AuthStore
      const session = yield* store.findSessionById(sessionId)
      if (session === undefined || session.userId !== userId || session.revokedAt !== null) {
        return yield* new NotFound({ entity: "session", id: sessionId })
      }
      const ended = yield* store.revokeSession(sessionId, new Date())
      yield* record({ action: "auth.session_revoked", entityId: userId, entityType: "user" })
      yield* sessionsChanged(userId)
      return ended === undefined ? [] : [ended]
    }),
})

/** Ends one of the person's sessions; ending the current one also clears its cookie. */
export const revokeOwnSession = (sessionId: string) =>
  Effect.gen(function* () {
    const current = yield* CurrentSession
    yield* endProviderSessions(yield* revokeOne.execute(sessionId))
    const setCookies = current.id === sessionId ? [yield* clearSessionCookie] : []
    return { value: undefined, setCookies } satisfies Issued<void>
  })

const revokeOthers = Command.make("auth.sessions_revoked", {
  input: Schema.Struct({}),
  output: EndedSessions,
  idempotent: false,
  authorize: () => Effect.void,
  run: () =>
    Effect.gen(function* () {
      const userId = yield* currentUser("auth.sessions_revoked")
      const current = yield* CurrentSession
      const ended = yield* (yield* AuthStore).revokeUserSessions(userId, new Date(), current.id)
      yield* record({ action: "auth.sessions_revoked", entityId: userId, entityType: "user" })
      yield* sessionsChanged(userId)
      return ended
    }),
})

/** Ends every other session of the person, here and at the provider. */
export const revokeOtherSessions = Effect.flatMap(revokeOthers.execute({}), endProviderSessions)

const signOutCommand = Command.make("auth.signed_out", {
  input: Schema.String,
  output: EndedSessions,
  idempotent: false,
  authorize: () => Effect.void,
  run: (sessionId) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("auth.signed_out")
      const ended = yield* (yield* AuthStore).revokeSession(sessionId, new Date(), "signed_out")
      yield* record({ action: "auth.signed_out", entityId: userId, entityType: "user" })
      yield* sessionsChanged(userId)
      return ended === undefined ? [] : [ended]
    }),
})

/**
 * Signs the request's session out, whatever state it is in; a request without one only gets its
 * cookie cleared.
 */
export const signOut = (headers: Headers) =>
  Effect.gen(function* () {
    const sessions = yield* Sessions
    const resolved = yield* sessions.resolveWithoutRefresh(headers).pipe(Effect.option)
    let location: string | null = null
    if (resolved._tag === "Some") {
      const ended = yield* signOutCommand
        .execute(resolved.value.sessionId)
        .pipe(Effect.provideService(CurrentActor, resolved.value.actor), Effect.orDie)
      yield* endProviderSessions(ended)
      location = yield* providerSignOutPage(ended)
    } else {
      // A session that cannot be used right now (waiting to be confirmed with the provider, the
      // server in recovery mode, another browser's binding) still ends: a copied token must not
      // work again later.
      const store = yield* AuthStore
      const name = sessionCookieName((yield* AppConfig).url)
      for (const token of cookieValues(headers, name)) {
        const found = yield* store.findSession(sha256Hex(token))
        if (found === undefined || found.session.revokedAt !== null) continue
        const ended = yield* signOutCommand.execute(found.session.id).pipe(
          Effect.provideService(CurrentActor, {
            _tag: "user",
            userId: found.session.userId,
            role: found.member?.role ?? "member",
          }),
          Effect.orDie,
        )
        yield* endProviderSessions(ended)
      }
    }
    return {
      value: { location },
      setCookies: [yield* clearSessionCookie],
    } satisfies Issued<SignedOut>
  })

/**
 * Who signed this browser out themselves, if its session ended that way and they are still an
 * active member: their last edits may still be saved, with the rights they hold now. A session
 * revoked, expired or switched away gives nobody.
 */
export const signedOutActor = (headers: Headers) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const name = sessionCookieName((yield* AppConfig).url)
    for (const token of cookieValues(headers, name)) {
      const found = yield* store.findSession(sha256Hex(token))
      if (found === undefined || found.session.revokedReason !== "signed_out") continue
      if (found.member === null || found.member.deactivatedAt !== null) return null
      if (found.session.authEpoch !== found.state.epoch) return null
      return { _tag: "user", userId: found.session.userId, role: found.member.role } as const
    }
    return null
  })

/** What the person manages themselves under the active provider. */
export const ownSecurity = Effect.gen(function* () {
  yield* currentUser("auth.security")
  const current = yield* CurrentSession
  const store = yield* AuthStore
  const providers = yield* AuthProviders
  const session = yield* store.findSessionById(current.id)
  if (session === undefined) return yield* new Unauthorized({ message: "The session ended" })
  const provider = providers.get(session.provider)
  const service = provider?.selfService
  const methods: Array<ReauthMethod> = []
  if (provider?.reauthenticate !== undefined) methods.push("password", "code")
  if (provider?.redirect !== undefined) methods.push("redirect")
  methods.push("server_code")
  return {
    provider: session.provider,
    selfServicePath: service?.path ?? null,
    changePassword: service?.changePassword ?? false,
    secondFactor: service?.secondFactor ?? false,
    passkeys: service?.passkeys ?? false,
    reauthentication: methods,
    sessionSecondFactor: session.mfaAt !== null,
  } satisfies OwnSecurity
})

const passwordWasReset = Command.make("auth.password_reset", {
  input: Schema.Struct({ userId: Schema.String, builtinIssuer: Schema.NullOr(Schema.String) }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.void,
  run: ({ userId, builtinIssuer }) =>
    Effect.gen(function* () {
      const store = yield* AuthStore
      // The link went to the account's address and the password is set: an account whose
      // password sign-in was removed has it again, or the new password would sign nobody in.
      if (
        builtinIssuer !== null &&
        (yield* store.findLinkByUser(BUILTIN_PROVIDER, builtinIssuer, userId as UserId)) ===
          undefined
      ) {
        yield* store
          .insertLink({
            provider: BUILTIN_PROVIDER,
            issuer: builtinIssuer,
            subject: userId,
            userId: userId as UserId,
            linkedBy: "reset",
            linkedByUser: null,
          })
          .pipe(Effect.orDie)
        yield* record({
          action: "auth.identity_linked",
          entityId: userId as UserId,
          entityType: "user",
          details: {
            provider: BUILTIN_PROVIDER,
            issuer: builtinIssuer,
            subject: userId,
            reason: "password_reset",
          },
        })
      }
      yield* store.revokeUserSessions(userId as UserId, new Date())
      yield* store.forgetTrustedDevices(userId as UserId)
      yield* record({
        action: "auth.password_reset",
        entityId: userId as UserId,
        entityType: "user",
      })
      yield* sessionsChanged(userId as UserId)
    }),
})

/** Sets a new password from a reset link; every session of the person ends. */
export const resetPassword = (input: PasswordResetInput, request: SignInRequest) =>
  Effect.gen(function* () {
    yield* assertPasswordAllowed(input.password)
    const { provider, state, settings } = yield* activeProvider
    if (provider.resetPassword === undefined) {
      return yield* new ValidationError({
        message: "The sign-in provider has no password resets here",
        field: "token",
      })
    }
    const subject = yield* provider.resetPassword(input.token, input.password, request, settings)
    if (subject === null) {
      return yield* new ValidationError({
        message: "The link is invalid or expired",
        field: "token",
      })
    }
    // The built-in provider's subject is the account itself, linked or not.
    const builtin = provider.id === BUILTIN_PROVIDER
    const userId = builtin
      ? subject
      : (yield* (yield* AuthStore).findLinkBySubject(provider.id, state.issuer, subject))?.userId
    if (userId !== undefined) {
      yield* passwordWasReset
        .execute({ userId, builtinIssuer: builtin ? state.issuer : null })
        .pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: "auth" }), Effect.orDie)
    }
  })

/**
 * The provider's own pages for the signed-in person (password, second factor, passkeys). Core
 * checks its session first and applies what the page changed: a second factor passed counts for
 * the session, a changed password may end the others.
 */
export const selfService = (providerId: string, request: Request, headers: Headers) =>
  Effect.gen(function* () {
    // Not the active provider's: nothing is there, whoever asks.
    const active = yield* activeProvider
    if (active.provider.id !== providerId || active.provider.selfService === undefined) {
      return yield* new NotFound({ entity: "page", id: providerId })
    }
    const resolved = yield* (yield* Sessions).resolve(headers)
    if (resolved.scope === "recovery") {
      return yield* new Unauthorized({
        message: "A recovery session reaches the auth settings only",
      })
    }
    const store = yield* AuthStore
    const session = yield* store.findSessionById(resolved.sessionId)
    const { provider } = yield* activeProvider
    const service = provider.selfService
    if (session === undefined || provider.id !== providerId || service === undefined) {
      return yield* new NotFound({ entity: "page", id: providerId })
    }
    // Past the allowance of refused passwords, these pages check none either.
    if (request.method === "POST") yield* passwordGuessesLeft(session.userId)
    const outcome = yield* service.handle(request, {
      subject: session.subject,
      sessionRef: session.providerSessionRef,
      secondFactorPassed: session.mfaAt !== null,
    })
    if (outcome.secondFactorRemoved === true) yield* store.clearUserMfa(session.userId)
    if (outcome.passwordRefused === true) {
      yield* countRefusedPassword(
        session.userId,
        new URL(request.url).pathname,
        "The password is not correct",
      ).pipe(Effect.provideService(CurrentActor, resolved.actor))
    }
    if (outcome.secondFactorPassed === true) yield* store.setSessionMfa(session.id, new Date())
    if (outcome.sessionRef !== undefined) {
      yield* store.setProviderSessionRef(session.id, outcome.sessionRef)
    }
    if (outcome.passwordChanged !== undefined) yield* store.forgetTrustedDevices(session.userId)
    if (outcome.passwordChanged?.endOtherSessions === true) {
      // As "sign out everywhere else": recorded, and the other sockets close on every instance.
      yield* revokeOthers.execute({}).pipe(
        Effect.flatMap(endProviderSessions),
        Effect.provideService(CurrentActor, resolved.actor),
        Effect.provideService(CurrentSession, {
          id: session.id,
          scope: resolved.scope,
          twoFactorRequired: resolved.twoFactorRequired,
        }),
        Effect.orDie,
      )
    }
    return outcome.response
  })

// --- Recovery -------------------------------------------------------------------------

const recoveryLinkCreated = Command.make("auth.recovery_link_created", {
  input: Schema.String,
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.void,
  run: (userId) =>
    record({
      action: "auth.recovery_link_created",
      entityId: userId as UserId,
      entityType: "user",
    }),
})

/** A one-time link for the owner into a session limited to the auth settings; CLI only. */
export const issueRecoveryLink = (ownerId: UserId) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const store = yield* AuthStore
    const token = generateToken()
    const expiresAt = new Date(Date.now() + RECOVERY_LINK_MS)
    yield* store.insertToken({
      kind: "recovery",
      tokenHash: sha256Hex(token),
      userId: ownerId,
      sessionId: null,
      data: {},
      authEpoch: (yield* store.state()).epoch,
      expiresAt,
    })
    yield* recoveryLinkCreated.execute(ownerId).pipe(Effect.orDie)
    return { url: new URL(`${RECOVERY_PATH}${token}`, config.url).toString(), expiresAt }
  })

const recoveryUsed = Command.make("auth.recovery_used", {
  input: Schema.Struct({ token: Schema.String, headers: Schema.Any }),
  output: Schema.NullOr(Schema.String),
  idempotent: false,
  authorize: () => Effect.void,
  run: ({ token, headers }) =>
    Effect.gen(function* () {
      const store = yield* AuthStore
      const found = yield* store.consumeToken("recovery", sha256Hex(token), new Date())
      const state = yield* store.state()
      if (found === null || found === undefined || found.userId === null) return null
      if (found.authEpoch !== state.epoch) return null
      const owner = (yield* store.listCandidates()).find(
        (person) =>
          person.userId === found.userId &&
          person.role === "owner" &&
          person.deactivatedAt === null,
      )
      if (owner === undefined) return null
      const issued = yield* issueSession({
        userId: owner.userId,
        scope: "recovery",
        provider: "recovery",
        issuer: BUILTIN_ISSUER,
        subject: owner.userId,
        sessionRef: null,
        mfaAt: null,
        epoch: state.epoch,
        revalidateEverySeconds: undefined,
        headers: headers as Headers,
      })
      yield* record({ action: "auth.recovery_used", entityId: owner.userId, entityType: "user" })
      return issued.cookie
    }),
})

/** Opens the owner's recovery session from a link; null for a used, expired or foreign link. */
export const useRecoveryLink = (token: string, request: SignInRequest) =>
  recoveryUsed
    .execute({ token, headers: request.headers })
    .pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: "auth" }), Effect.orDie)
