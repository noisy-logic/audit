/**
 * Host-side commands behind `audit create-owner`, `audit reset-password` and `audit reindex`.
 * Whoever can run the binary already controls the database, so these run as the
 * system actor and skip sign-in. Every change is still a named command with its own trail entry.
 *
 * Password links belong to the built-in provider. While another provider signs people in,
 * `create-owner` prints the owner a recovery link into the auth settings instead (where they link
 * their sign-in), and `reset-password` refuses: that provider manages passwords.
 */
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { createAccount, normalizeEmail } from "../identity/accounts.ts"
import * as identity from "../identity/commands.ts"
import { IdentityStore } from "../identity/ports.ts"
import { resetIdentifier } from "../identity/reset-token.ts"
import { reindexSearch } from "../search/reindex.ts"
import { record } from "../trail.ts"
import type { UserId } from "@audit/domain/ids"
import { PasswordResetLink } from "@audit/domain/identity/schema"
import { generateToken } from "../shared/tokens.ts"
import { issueRecoveryLink } from "../auth/account.ts"
import { AuthStore } from "../auth/ports.ts"
import { requireBuiltinActive } from "../auth/state.ts"
import { BUILTIN_PROVIDER } from "@audit/domain/auth/schema"
import { AppConfig } from "../shared/config.ts"
import { turnOnAtSetup } from "../components/commands.ts"
import { Effect, Schema } from "effect"

const RESET_LINK_HOURS = 24

/** A password nobody knows: the owner sets their own through the one-time link. */
const unknownPassword = () => generateToken(24)

/** Issues a one-time reset link for any account, owners included (the host controls the box). */
const issueResetLink = Command.make("member.password_reset_link_created", {
  input: Schema.String,
  output: PasswordResetLink,
  authorize: () => Effect.void,
  run: (userId) =>
    Effect.gen(function* () {
      const store = yield* IdentityStore
      const config = yield* AppConfig
      const token = generateToken(24)
      const expiresAt = new Date(Date.now() + RESET_LINK_HOURS * 3_600_000)
      yield* store.insertResetToken({ identifier: resetIdentifier(token), userId, expiresAt })
      yield* record({
        action: "member.password_reset_link_created",
        entityId: userId as UserId,
        entityType: "user",
        details: { via: "cli" },
      })
      return { url: new URL(`/reset-password?token=${token}`, config.url).toString(), expiresAt }
    }),
})

/**
 * New owner account for an email with no account yet: with a password nobody knows under the
 * built-in provider, else with no sign-in until the owner links one.
 */
const createOwnerAccount = Command.make("operator.owner_created", {
  input: Schema.Struct({
    name: Schema.String,
    email: Schema.String,
    password: Schema.NullOr(Schema.String),
  }),
  output: Schema.String,
  authorize: () => Effect.void,
  run: ({ password, ...input }) =>
    createAccount({
      ...input,
      role: "owner",
      invitedBy: null,
      linkedBy: "cli",
      ...(password === null ? { unlinked: true as const } : { password }),
    }).pipe(Effect.map((userId) => userId as string)),
})

/** Gives an existing member the owner role; sessions and password stay as they are. */
const promoteToOwner = Command.make("member.role_changed", {
  input: Schema.String,
  output: Schema.Void,
  authorize: () => Effect.void,
  run: (userId) =>
    Effect.gen(function* () {
      const store = yield* IdentityStore
      const authz = yield* Authz
      const role = yield* store.findMemberRole(userId as UserId)
      if (role === undefined || role === "owner") return
      yield* store.updateMemberRole(userId as UserId, "owner")
      yield* authz.rebuild({ userId: userId as UserId })
      yield* record({
        action: "member.role_changed",
        entityId: userId as UserId,
        entityType: "user",
        diff: { role: [role, "owner"] },
        details: { via: "cli" },
      })
    }),
})

const accountByEmail = (email: string) =>
  Effect.gen(function* () {
    const store = yield* IdentityStore
    return yield* store.findUserByEmail(normalizeEmail(email))
  })

export type OwnerStatus = "setup" | "created" | "promoted" | "unchanged"

export interface OwnerResult {
  readonly status: OwnerStatus
  readonly email: string
  /** `password`: a one-time link to set the built-in password; `recovery`: into the auth settings. */
  readonly link: "password" | "recovery"
  readonly url: string
  readonly expiresAt: Date
}

interface OwnerInput {
  readonly email: string
  readonly name: string
  readonly workspaceName: string
}

/**
 * An owner for the workspace that exists: a new account for an unknown email, or the existing
 * member promoted, with a one-time password link (a recovery link while another provider signs
 * people in).
 */
export const addOwner = (input: OwnerInput) =>
  Effect.gen(function* () {
    const store = yield* IdentityStore
    const email = normalizeEmail(input.email)
    const builtin = (yield* (yield* AuthStore).state()).provider === BUILTIN_PROVIDER
    let userId: string
    let status: OwnerStatus
    const account = yield* accountByEmail(email)
    if (account === undefined) {
      userId = yield* createOwnerAccount.execute({
        name: input.name,
        email,
        password: builtin ? unknownPassword() : null,
      })
      status = "created"
    } else {
      userId = account.id
      const role = yield* store.findMemberRole(account.id)
      status = role === "owner" ? "unchanged" : "promoted"
      // Reactivating an active member is a no-op, so a deactivated owner-to-be comes back too.
      yield* identity.reactivateMember.execute(account.id)
      yield* promoteToOwner.execute(account.id)
    }
    const link = builtin
      ? yield* issueResetLink.execute(userId)
      : yield* issueRecoveryLink(userId as UserId)
    return {
      status,
      email,
      link: builtin ? "password" : "recovery",
      url: link.url,
      expiresAt: link.expiresAt,
    } satisfies OwnerResult
  })

/**
 * Recovery path for a lost owner. With no workspace it runs setup as the setup page does (one
 * setup at a time across instances, what a setup that died left taken back first), turning on no
 * component; otherwise, or when a setup running elsewhere made the workspace first, `addOwner`.
 */
export const createOwner = (input: OwnerInput) =>
  Effect.gen(function* () {
    const store = yield* IdentityStore
    if (yield* store.workspaceExists()) return yield* addOwner(input)
    const email = normalizeEmail(input.email)
    const setUp = yield* turnOnAtSetup(
      [],
      identity.completeSetup.executeUnknown({
        token: "cli",
        workspaceName: input.workspaceName,
        name: input.name,
        email,
        password: unknownPassword(),
      }),
    ).pipe(Effect.result)
    if (setUp._tag === "Failure") {
      if (setUp.failure._tag === "Conflict" && (yield* store.workspaceExists())) {
        return yield* addOwner(input)
      }
      return yield* Effect.fail(setUp.failure)
    }
    const userId = setUp.success
    // Setup runs under the built-in provider, which a new workspace always starts with.
    const link = yield* issueResetLink.execute(userId)
    return {
      status: "setup",
      email,
      link: "password",
      url: link.url,
      expiresAt: link.expiresAt,
    } satisfies OwnerResult
  })

/**
 * One-time password link for an existing account; null when no account has that email. Refused
 * while another provider than the built-in one signs people in.
 */
export const resetPassword = (email: string) =>
  Effect.gen(function* () {
    yield* requireBuiltinActive("reset-password")
    const account = yield* accountByEmail(email)
    if (account === undefined) return null
    const link = yield* issueResetLink.execute(account.id)
    return { email: account.email, url: link.url, expiresAt: link.expiresAt }
  })

/** Recomputes search text for every indexed entity. */
export const reindex = reindexSearch
