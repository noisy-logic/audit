/**
 * Proving it is you again before a sensitive action (components, auth settings, role management,
 * linking a privileged account). Only the active provider is asked, for the session's own subject,
 * so a password left over from another provider proves nothing. A provider with a redirect asks the
 * person to sign in there again (`startRedirect` with `reauthenticate`); one with no way to check
 * at all is confirmed with a one-time code printed on the server (`audit auth reauth-code`).
 *
 * What comes back is a proof: random, stored hashed, valid five minutes, for one action, in the
 * session that asked, and good once.
 */
import { CurrentActor } from "@audit/domain/actor"
import {
  PROOF_REQUIRED,
  type ReauthAction,
  type ReauthenticateInput,
  type ReauthProofIssued,
} from "@audit/domain/auth/schema"
import { AuthUnavailable, Forbidden, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Effect, Schema, Semaphore } from "effect"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { IdentityReads } from "../identity/ports.ts"
import { CurrentSession } from "../identity/sessions.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { generateToken, sha256Hex } from "../shared/tokens.ts"
import { record } from "../trail.ts"
import { AuthStore } from "./ports.ts"
import { AuthProviders } from "./provider.ts"
import { openSettings } from "./provider-settings.ts"

/** Refused confirmations allowed per person; past them, no credential is even checked. */
export const REAUTH_BUCKET = "reauth"
const PROOF_MS = 5 * 60_000
const SERVER_CODE_MS = 10 * 60_000

/** An audit entry for a refused confirmation, as failed sign-ins have. */
const recordRefusal = Command.make("auth.reauthentication_failed", {
  input: Schema.Struct({ action: Schema.String, reason: Schema.String }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.void,
  run: (details) => record({ action: "auth.reauthentication_failed", details }),
})

/** Writes a proof for `action` in session `sessionId`. */
export const issueProof = (input: {
  readonly userId: UserId
  readonly sessionId: string
  readonly action: ReauthAction
  readonly epoch: number
}) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const proof = generateToken()
    const expiresAt = new Date(Date.now() + PROOF_MS)
    yield* store.insertToken({
      kind: "proof",
      tokenHash: sha256Hex(proof),
      userId: input.userId,
      sessionId: input.sessionId,
      data: { action: input.action },
      authEpoch: input.epoch,
      expiresAt,
    })
    return { proof, expiresAt } satisfies ReauthProofIssued
  })

/**
 * A password refused outside reauthentication (the person's own security pages, the owner's test
 * sign-in) is a guess all the same: it counts against the same allowance and is recorded.
 */
export const countRefusedPassword = (userId: UserId, action: string, reason: string) =>
  Effect.gen(function* () {
    yield* (yield* RateLimiter).check(REAUTH_BUCKET, userId).pipe(Effect.ignore)
    yield* recordRefusal.execute({ action, reason }).pipe(Effect.orDie)
  })

/** Records a confirmation or test the provider refused on the way back from a redirect. */
export const recordRefusedConfirmation = (action: string, reason: string) =>
  recordRefusal.execute({ action, reason }).pipe(Effect.orDie)

/** Refuses at once, checking nothing, once the person's allowance of refused passwords is used. */
export const passwordGuessesLeft = (userId: UserId) =>
  Effect.gen(function* () {
    yield* (yield* RateLimiter).peek(REAUTH_BUCKET, userId)
  })

const refuse = (action: ReauthAction, reason: string) =>
  Effect.gen(function* () {
    const userId = yield* currentUser(action)
    yield* (yield* RateLimiter).check(REAUTH_BUCKET, userId).pipe(Effect.ignore)
    yield* recordRefusal.execute({ action, reason }).pipe(Effect.orDie)
    return yield* new Forbidden({ action, message: reason })
  })

/**
 * One check at a time per person in this process, so parallel guesses are counted one after the
 * other against the limit instead of all passing its first look.
 */
const checking = new Map<UserId, Semaphore.Semaphore>()
const oneAtATime = (userId: UserId) => {
  let lock = checking.get(userId)
  if (lock === undefined) {
    lock = Semaphore.makeUnsafe(1)
    checking.set(userId, lock)
  }
  return lock
}

/**
 * Checks the person again with the active provider and returns a proof. Once 10 were refused
 * within 15 minutes, the next is refused without checking anything.
 */
export const reauthenticate = (input: ReauthenticateInput) =>
  Effect.flatMap(currentUser(input.action), (userId) =>
    oneAtATime(userId).withPermit(check(userId, input)),
  )

const check = (userId: UserId, input: ReauthenticateInput) =>
  Effect.gen(function* () {
    const current = yield* CurrentSession
    const store = yield* AuthStore
    const providers = yield* AuthProviders
    const limiter = yield* RateLimiter
    yield* limiter.peek(REAUTH_BUCKET, userId)
    const session = yield* store.findSessionById(current.id)
    const state = yield* store.state()
    if (session === undefined) return yield* refuse(input.action, "The session ended")
    const proof = () =>
      issueProof({ userId, sessionId: session.id, action: input.action, epoch: state.epoch })
    // The recovery link was printed on the server minutes ago; it is the proof for its own scope.
    if (session.scope === "recovery") {
      if (input.action !== "auth.settings") {
        return yield* refuse(input.action, "A recovery session reaches the auth settings only")
      }
      return yield* proof()
    }
    if (input.serverCode !== undefined) {
      const code = yield* store.consumeToken("reauth_code", sha256Hex(input.serverCode), new Date())
      if (code === undefined || code.userId !== userId || code.authEpoch !== state.epoch) {
        return yield* refuse(input.action, "The server code is not correct or has expired")
      }
      return yield* proof()
    }
    const provider = providers.get(session.provider)
    if (provider?.reauthenticate === undefined) {
      return yield* new ValidationError({
        message:
          provider?.redirect === undefined
            ? "This sign-in provider cannot check you again: ask for a code with `audit auth reauth-code` on the server"
            : "Confirm by signing in with the provider again",
        field: "method",
      })
    }
    if (input.password === undefined && input.code === undefined) {
      return yield* new ValidationError({
        message: "Enter your password to confirm",
        field: "password",
      })
    }
    const account = yield* (yield* IdentityReads).findAccount(userId)
    if (account === undefined) return yield* refuse(input.action, "The session ended")
    const outcome = yield* provider.reauthenticate(
      session.subject,
      {
        ...(input.password === undefined ? {} : { password: input.password }),
        ...(input.code === undefined ? {} : { code: input.code }),
      },
      { email: account.email, settings: yield* openSettings(provider.id, state.settings) },
    )
    if (outcome === "ok") {
      // The provider may have answered after a switch: its word counts for nothing then.
      if ((yield* store.state()).epoch !== state.epoch) {
        return yield* new AuthUnavailable({
          message: "The sign-in provider changed while confirming; sign in again",
        })
      }
      return yield* proof()
    }
    if (outcome === "needs_password") {
      return yield* new ValidationError({
        message: "Enter your password to confirm",
        field: "password",
      })
    }
    if (outcome === "needs_code") {
      return yield* new ValidationError({
        message: "Enter the code from your authenticator app with your password",
        field: "code",
      })
    }
    if (outcome === "unavailable") {
      return yield* new ValidationError({
        message:
          input.password === undefined
            ? "This account has no authenticator app to confirm with"
            : "This account has no password; confirm with a code from your authenticator app instead",
        field: input.password === undefined ? "code" : "password",
      })
    }
    return yield* refuse(
      input.action,
      input.password === undefined
        ? "The two-factor code is not correct"
        : "The password is not correct",
    )
  })

/**
 * Takes the proof for `action` in this session; refused unless it is unused, unexpired, from this
 * epoch and for exactly this. The system (CLI, jobs) needs none.
 */
export const consumeProof = (proof: string | undefined, action: ReauthAction) =>
  Effect.gen(function* () {
    if ((yield* CurrentActor)._tag === "system") return
    const current = yield* Effect.serviceOption(CurrentSession)
    const store = yield* AuthStore
    const missing = new Forbidden({
      action,
      message: PROOF_REQUIRED,
    })
    if (proof === undefined || current._tag === "None") return yield* missing
    const token = yield* store.consumeToken("proof", sha256Hex(proof), new Date())
    const state = yield* store.state()
    if (
      token === undefined ||
      token.sessionId !== current.value.id ||
      token.data["action"] !== action ||
      token.authEpoch !== state.epoch
    ) {
      return yield* missing
    }
  })

/** A one-time code for `userId`, printed by the CLI, for providers that cannot check anyone again. */
export const issueServerCode = (userId: UserId) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const code = generateToken(12)
    const expiresAt = new Date(Date.now() + SERVER_CODE_MS)
    yield* store.insertToken({
      kind: "reauth_code",
      tokenHash: sha256Hex(code),
      userId,
      sessionId: null,
      data: {},
      authEpoch: (yield* store.state()).epoch,
      expiresAt,
    })
    return { code, expiresAt }
  })
