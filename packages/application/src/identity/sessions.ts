/**
 * Turns core's session cookie into the `CurrentActor`. Every entry point resolves identity here
 * alone (HTTP, `/rpc`, `/collab`, files): the row core wrote when a provider proved who someone is
 * decides, checked against the auth epoch, membership and deactivation, the idle and maximum
 * lifetime, the browser binding and the workspace's second-factor policy.
 *
 * Sessions of a provider that can end its own sessions (`revalidate`) are asked about again in the
 * background, one call at a time per session; past `revalidate_after` a request asks inline, and a
 * provider that does not answer makes it a 503, never a sign-out. Socket rechecks read the row
 * alone and close a socket whose session needs asking: the reconnect asks. A session the provider
 * ended is revoked and recorded (`auth.session_ended`) in one transaction.
 */
import { type Actor, CurrentActor } from "@audit/domain/actor"
import type { SessionScope } from "@audit/domain/auth/schema"
import { AuthUnavailable, Unauthorized } from "@audit/domain/errors"
import {
  defaultWorkspaceSettings,
  policyRequiresTwoFactor,
  type WorkspaceSettings,
} from "@audit/domain/identity/schema"
import { UserId } from "@audit/domain/ids"
import { isPrivileged } from "@audit/domain/permissions"
import { Context, Effect, Layer, Redacted, Schema } from "effect"
import { AuthStore, type SessionLookup, type SessionRecord } from "../auth/ports.ts"
import { AuthProviders } from "../auth/provider.ts"
import { openSettings } from "../auth/provider-settings.ts"
import { settingsIfActive } from "../auth/state.ts"
import {
  assessBinding,
  bindingOf,
  CLIENT_IP_HEADER,
  cookieValues,
  newToken,
  serializeCookie,
  sessionCookieName,
} from "../auth/cookies.ts"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { AppConfig } from "../shared/config.ts"
import type { EventBus } from "../shared/event-bus.ts"
import { Secrets } from "../shared/secrets.ts"
import type { Transactions } from "../shared/transactions.ts"
import { record, type TrailStore } from "../trail.ts"
import { sha256Hex } from "../shared/tokens.ts"
import { IdentityReads } from "./ports.ts"

export interface ResolvedSession {
  readonly actor: Extract<Actor, { _tag: "user" }>
  readonly sessionId: string
  /** `recovery`: a one-time server link's session, limited to the auth settings. */
  readonly scope: SessionScope
  /** The workspace requires a second factor for this person and this sign-in had none. */
  readonly twoFactorRequired: boolean
}

export type SessionError = Unauthorized | AuthUnavailable

export interface SessionsShape {
  readonly resolve: (headers: Headers) => Effect.Effect<ResolvedSession, SessionError>
  /**
   * Same checks as `resolve` on the stored row alone: the read neither extends the session, nor
   * re-binds it, nor asks the provider. Background rechecks use it, so an idle socket cannot keep
   * its session alive past the idle timeout.
   */
  readonly resolveWithoutRefresh: (headers: Headers) => Effect.Effect<ResolvedSession, SessionError>
}

export class Sessions extends Context.Service<Sessions, SessionsShape>()(
  "@audit/application/Sessions",
) {}

/** The session of the request being served, for proofs bound to it. */
export class CurrentSession extends Context.Service<
  CurrentSession,
  {
    readonly id: string
    readonly scope: SessionScope
    readonly twoFactorRequired: boolean
  }
>()("@audit/application/CurrentSession") {}

const DAY_MS = 86_400_000
/** Activity is written at most this often per session; the idle timeout is counted in days. */
const TOUCH_INTERVAL_MS = 3_600_000
/** The cookie's own lifetime; the workspace's limits are checked on the row. */
export const SESSION_COOKIE_SECONDS = 365 * 86_400
/** A recovery session ends after this, whatever the workspace allows. */
export const RECOVERY_SESSION_SECONDS = 3_600

export interface NewCoreSession {
  readonly userId: UserId
  readonly scope: SessionScope
  readonly provider: string
  readonly issuer: string
  readonly subject: string
  readonly sessionRef: string | null
  readonly mfaAt: Date | null
  readonly epoch: number
  readonly revalidateEverySeconds: number | undefined
  /** The request's session headers: the binding is taken from them. */
  readonly headers: Headers
}

/** Writes a session and returns it with the `Set-Cookie` that hands its token to the browser. */
export const issueSession = (input: NewCoreSession) =>
  Effect.gen(function* () {
    const config = yield* AppConfig
    const store = yield* AuthStore
    const { token, hash } = newToken()
    const now = Date.now()
    const lifetime = input.scope === "recovery" ? RECOVERY_SESSION_SECONDS : SESSION_COOKIE_SECONDS
    const session = yield* store.insertSession({
      tokenHash: hash,
      userId: input.userId,
      scope: input.scope,
      provider: input.provider,
      issuer: input.issuer,
      subject: input.subject,
      providerSessionRef: input.sessionRef,
      mfaAt: input.mfaAt,
      authEpoch: input.epoch,
      revalidateAfter:
        input.revalidateEverySeconds === undefined
          ? null
          : new Date(now + input.revalidateEverySeconds * 1000),
      ...bindingOf(Redacted.value(config.secretKey), input.headers),
      ipAddress: input.headers.get(CLIENT_IP_HEADER),
      userAgent: input.headers.get("user-agent"),
      expiresAt: new Date(now + lifetime * 1000),
    })
    return {
      session,
      cookie: serializeCookie(config.url, sessionCookieName(config.url), token, lifetime),
    }
  })

/** The `Set-Cookie` that removes the session cookie. */
export const clearSessionCookie = Effect.gen(function* () {
  const config = yield* AppConfig
  return serializeCookie(config.url, sessionCookieName(config.url), "", 0)
})

/** A session its provider says ended there: revoked here, with its audit entry. */
const endedAtProvider = Command.make("auth.session_ended", {
  input: Schema.Struct({ sessionId: Schema.String, userId: UserId, provider: Schema.String }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.void,
  run: ({ sessionId, userId, provider }) =>
    Effect.gen(function* () {
      yield* (yield* AuthStore).revokeSession(sessionId, new Date())
      yield* record({
        action: "auth.session_ended",
        entityId: userId,
        entityType: "user",
        details: { provider, reason: "ended_at_provider" },
      })
    }),
})

export const sessionsLayer = Layer.effect(
  Sessions,
  Effect.gen(function* () {
    const reads = yield* IdentityReads
    const store = yield* AuthStore
    const authz = yield* Authz
    const config = yield* AppConfig
    const providers = yield* AuthProviders
    const secrets = yield* Secrets
    // What recording an ended session needs, from the layer's own context: `resolve` has none.
    const commands = yield* Effect.context<
      Transactions | Command.IdempotencyStore | TrailStore | EventBus | AuthStore | Secrets
    >()
    const secret = Redacted.value(config.secretKey)
    const cookieName = sessionCookieName(config.url)
    /** Sessions whose provider is being asked right now: one call in flight per session. */
    const revalidating = new Set<string>()

    const settings = Effect.map(
      reads.findWorkspaceSettings(),
      (stored): WorkspaceSettings => stored ?? defaultWorkspaceSettings,
    )

    const unauthorized = (message: string) => Effect.fail(new Unauthorized({ message }))

    /** The first cookie value naming a session; a shadowing cookie of the same name is skipped. */
    const find = (headers: Headers) =>
      Effect.gen(function* () {
        // A live session wins over an ended one: a planted token of a revoked row must not sign
        // the browser out of its own.
        let ended: SessionLookup | undefined
        for (const value of cookieValues(headers, cookieName)) {
          const found = yield* store.findSession(sha256Hex(value))
          if (found === undefined) continue
          if (found.session.revokedAt === null) return found
          ended ??= found
        }
        return ended
      })

    /** Ends core's session and the provider's behind it, which must not outlive it. */
    const end = (session: SessionRecord, message: string) =>
      Effect.gen(function* () {
        const ended = yield* store.revokeSession(session.id, new Date())
        const provider = ended === undefined ? undefined : providers.get(ended.provider)
        if (ended?.ref != null && provider?.endSession !== undefined) {
          const settings = yield* settingsIfActive(provider.id).pipe(
            Effect.provideService(Secrets, secrets),
            Effect.provideService(AuthStore, store),
          )
          yield* provider.endSession(ended.ref, settings).pipe(Effect.ignore)
        }
        return yield* unauthorized(message)
      })

    /** Asks the provider whether its session still holds, and moves `revalidate_after` on. */
    const revalidate = (found: SessionLookup) =>
      Effect.gen(function* () {
        const { session, state } = found
        const provider = providers.get(session.provider)
        if (provider?.revalidate === undefined || provider.revalidateEverySeconds === undefined) {
          return yield* new AuthUnavailable({ message: "The sign-in provider is not loaded" })
        }
        if (session.providerSessionRef === null) return "revoked" as const
        const opened = yield* openSettings(provider.id, state.settings).pipe(
          Effect.provideService(Secrets, secrets),
        )
        const answer = yield* provider.revalidate(session.providerSessionRef, opened)
        if (answer === "valid") {
          yield* store.setRevalidateAfter(
            session.id,
            new Date(Date.now() + provider.revalidateEverySeconds * 1000),
          )
        } else {
          yield* endedAtProvider
            .execute({ sessionId: session.id, userId: session.userId, provider: provider.id })
            .pipe(
              Effect.orDie,
              Effect.provideService(CurrentActor, { _tag: "system", reason: "auth" }),
              Effect.provideContext(commands),
            )
        }
        return answer
      })

    /** A background revalidation once half the interval is gone, never two for one session. */
    const revalidateSoon = (found: SessionLookup, now: number) =>
      Effect.gen(function* () {
        const { session } = found
        const every = providers.get(session.provider)?.revalidateEverySeconds
        if (session.revalidateAfter === null || every === undefined) return
        if (session.revalidateAfter.getTime() - now > (every * 1000) / 2) return
        if (revalidating.has(session.id)) return
        revalidating.add(session.id)
        yield* Effect.forkDetach(
          revalidate(found).pipe(
            Effect.ignore,
            Effect.ensuring(Effect.sync(() => revalidating.delete(session.id))),
          ),
        )
      })

    const lookup = (headers: Headers, refresh: boolean) =>
      Effect.gen(function* () {
        const found = yield* find(headers)
        if (found === undefined) return yield* unauthorized("Not signed in")
        const { session, state, member } = found
        if (session.revokedAt !== null || session.authEpoch !== state.epoch) {
          return yield* unauthorized("The session ended")
        }
        if (session.scope === "full" && providers.recoveryMode) {
          return yield* new AuthUnavailable({
            message: "The server is in recovery mode; only the owner's recovery link signs in",
          })
        }
        if (
          session.scope === "full" &&
          (session.provider !== state.provider || session.issuer !== state.issuer)
        ) {
          return yield* unauthorized("The session ended")
        }
        if (member === null || member.deactivatedAt !== null) {
          return yield* end(session, "This account is not active in the workspace")
        }
        if (session.scope === "recovery" && member.role !== "owner") {
          return yield* end(session, "Only the owner can use a recovery session")
        }
        const now = Date.now()
        const policy = yield* settings
        if (now > session.expiresAt.getTime()) return yield* end(session, "The session expired")
        // Checked before the use is recorded, so a session past either limit cannot be revived
        // by reading it.
        if (now - session.lastSeenAt.getTime() > policy.idleDays * DAY_MS) {
          return yield* end(session, "The session expired after inactivity")
        }
        if (now - session.createdAt.getTime() > policy.sessionDays * DAY_MS) {
          return yield* end(session, "The session expired")
        }
        const current = bindingOf(secret, headers)
        const binding = assessBinding(session, current)
        if (binding === "reject") {
          // Someone else's browser: refused, and the session stays for its own.
          return yield* unauthorized("This session belongs to another browser")
        }
        if (session.revalidateAfter !== null && now > session.revalidateAfter.getTime()) {
          if (!refresh) return yield* unauthorized("The session must be confirmed again")
          if ((yield* revalidate(found)) === "revoked") {
            return yield* unauthorized("The session ended at the sign-in provider")
          }
        } else if (refresh) {
          yield* revalidateSoon(found, now)
        }
        if (refresh && binding === "rebind") yield* store.rebindSession(session.id, current)
        if (refresh && now - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
          yield* store.touchSession(session.id, new Date(now))
        }
        const userId = session.userId
        // Rights resolve only under the "admins" policy (cached for the request, so later checks
        // reuse them): a role may give a member an admin capability.
        const rights = policy.twoFactorPolicy === "admins" ? yield* authz.rights(userId) : null
        const needsTwoFactor = policyRequiresTwoFactor(
          policy.twoFactorPolicy,
          rights !== null && isPrivileged(rights),
        )
        const satisfied =
          session.mfaAt !== null ||
          session.scope === "recovery" ||
          (needsTwoFactor && (yield* store.providerSettings(session.provider)).mfaByProvider)
        return {
          actor: { _tag: "user", userId, role: member.role },
          sessionId: session.id,
          scope: session.scope,
          twoFactorRequired: needsTwoFactor && !satisfied,
        } satisfies ResolvedSession
      })

    return Sessions.of({
      resolve: (headers) => lookup(headers, true),
      resolveWithoutRefresh: (headers) => lookup(headers, false),
    })
  }),
)
