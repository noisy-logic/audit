/**
 * Which person a proven identity is, in this order:
 *
 * 1. Its link: the provider, issuer and subject were linked to someone. Their email no longer
 *    matters: a changed address never re-matches anyone.
 * 2. An existing account with the identity's email. A deactivated one refuses, and nothing further
 *    is tried. Linking happens only when the owner allowed it for this provider, the provider
 *    vouches for the address, the address is plain ASCII (lowercasing maps some other letters
 *    onto ASCII ones), and the person holds nothing beyond the member defaults; otherwise an admin
 *    links by hand. The link ends everything that signed in as that person before: password,
 *    passkeys, second factor, sessions, reset and feed tokens, push subscriptions. The person and
 *    the owner are told.
 * 3. An active invite to that (verified, ASCII) address, still checked as when it is accepted:
 *    the account is created with no local credential and linked.
 * 4. Refused: someone has to link the account by hand. So is an identity whose link the person or
 *    an admin removed: steps 2 and 3 never apply to it again.
 */
import { withdrawAccess } from "../contributions.ts"
import { CurrentActor } from "@audit/domain/actor"
import { BUILTIN_PROVIDER } from "@audit/domain/auth/schema"
import type { UserId } from "@audit/domain/ids"
import { heldPermissions } from "@audit/domain/permissions"
import { Effect } from "effect"
import { createAccount, normalizeEmail } from "../identity/accounts.ts"
import { applyInvite } from "../identity/invites.ts"
import { IdentityStore } from "../identity/ports.ts"
import { inviterStillAllowed, inviteStatus } from "../identity/queries.ts"
import { notify } from "../notifications/notify.ts"
import { builtInDefaults, memberRights } from "../roles/guard.ts"
import { emit, record } from "../trail.ts"
import { AuthStore, type ProviderSettingsRecord } from "./ports.ts"
import type { ProvenIdentity } from "./provider.ts"

/** `switched`: the provider, its configuration or the epoch changed while the sign-in ran. */
export type Refusal = "deactivated" | "needs_admin" | "switched" | "revoked"

export type Resolution =
  | { readonly _tag: "Linked"; readonly userId: UserId }
  | { readonly _tag: "Refused"; readonly reason: Refusal }

/** Lowercasing can turn other letters into ASCII ones (the Kelvin sign into `k`): never matched. */
export const isAsciiEmail = (email: string): boolean => /^[\x21-\x7e]+$/.test(email)

/**
 * Whether `userId` holds nothing beyond what every member holds by default, so a verified email
 * alone may hand the account over. Custom roles can equal an admin's rights, so this asks about
 * rights, not the built-in role.
 */
export const holdsOnlyMemberDefaults = (userId: UserId) =>
  Effect.gen(function* () {
    const rights = yield* memberRights(userId)
    if (rights === null) return false
    if (rights.role !== "member" && rights.role !== "guest") return false
    const defaults = new Set((yield* builtInDefaults("member")).map((held) => held.permission))
    return heldPermissions(rights).every(
      ({ permission, projectId }) => projectId === null && defaults.has(permission),
    )
  })

/** The link `identity` would get to an existing account by email, or why not. */
export const emailLinkProblem = (
  identity: Pick<ProvenIdentity, "email" | "emailVerified">,
  policy: Pick<ProviderSettingsRecord, "linkByEmail">,
  targetId: UserId,
) =>
  Effect.gen(function* () {
    if (!policy.linkByEmail) return "Linking by email is off for this provider"
    if (!identity.emailVerified) return "The provider does not vouch for the address"
    if (identity.email === null || !isAsciiEmail(identity.email)) {
      return "Addresses with letters outside ASCII are never linked automatically"
    }
    if (!(yield* holdsOnlyMemberDefaults(targetId))) {
      return "The account holds more than the member defaults"
    }
    return null
  })

/**
 * The automatic link takes the account over: whatever signed in as it before stops working, and
 * the person and the owner hear of it.
 */
const takeOver = (userId: UserId, provider: string, issuer: string) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const now = new Date()
    yield* store.revokeCredentials(userId)
    yield* withdrawAccess(userId)
    yield* store.revokeUserSessions(userId, now)
    yield* store.markEmailProven(userId, now)
    yield* record({
      action: "auth.account_linked",
      entityId: userId,
      entityType: "user",
      details: { provider, issuer, via: "verified_email" },
    })
    yield* emit({
      _tag: "SessionsEnded",
      userIds: [userId],
      entityId: null,
      projectId: null,
      actorId: null,
      version: null,
    })
    const owners = (yield* store.listCandidates()).filter(
      (candidate) => candidate.role === "owner" && candidate.deactivatedAt === null,
    )
    for (const recipient of new Set([userId, ...owners.map((owner) => owner.userId)])) {
      yield* notify({
        userId: recipient,
        kind: "account_linked",
        entityId: userId,
        projectId: null,
        // Named in the text: "<person> now signs in with <provider>".
        actorId: userId,
        payload: { title: provider },
        groupKey: `account_linked:${userId}`,
      })
    }
  })

/** Must run inside a command's transaction, as the system. */
export const resolveIdentity = (input: {
  readonly provider: string
  readonly identity: ProvenIdentity
  readonly policy: ProviderSettingsRecord
}) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const identities = yield* IdentityStore
    const { provider, identity, policy } = input
    const linked = yield* store.findLinkBySubject(provider, identity.issuer, identity.subject)
    if (linked !== undefined) {
      // A proposal signs nobody in; nor does an admin's link once the person holds more than a
      // member (promotions end such links, this covers any way rights grow).
      if (linked.confirmedAt === null)
        return { _tag: "Refused", reason: "needs_admin" } as Resolution
      if (
        linked.linkedBy === "admin" &&
        linked.confirmedBy !== "owner" &&
        !(yield* holdsOnlyMemberDefaults(linked.userId))
      ) {
        return { _tag: "Refused", reason: "needs_admin" } as Resolution
      }
      return { _tag: "Linked", userId: linked.userId } as Resolution
    }
    // The built-in provider's subjects are its accounts: an account without a link has none there.
    // An address the provider does not vouch for matches nobody, and says nothing about the
    // account behind it (not even that it is deactivated).
    if (provider === BUILTIN_PROVIDER || identity.email === null || !identity.emailVerified) {
      return { _tag: "Refused", reason: "needs_admin" } as Resolution
    }
    // Someone removed its link: only an admin links it again, never its address.
    if (yield* store.linkRemoved(provider, identity.issuer, identity.subject)) {
      return { _tag: "Refused", reason: "needs_admin" } as Resolution
    }
    const email = normalizeEmail(identity.email)
    const existing = yield* store.findCandidateByEmail(email)
    if (existing !== undefined) {
      if (existing.deactivatedAt !== null) {
        return { _tag: "Refused", reason: "deactivated" } as Resolution
      }
      // Already linked to another identity of this provider: an admin decides.
      if ((yield* store.findLinkByUser(provider, identity.issuer, existing.userId)) !== undefined) {
        return { _tag: "Refused", reason: "needs_admin" } as Resolution
      }
      if ((yield* emailLinkProblem(identity, policy, existing.userId)) !== null) {
        return { _tag: "Refused", reason: "needs_admin" } as Resolution
      }
      yield* store
        .insertLink({
          provider,
          issuer: identity.issuer,
          subject: identity.subject,
          userId: existing.userId,
          linkedBy: "verified_email",
          linkedByUser: null,
        })
        .pipe(Effect.orDie)
      yield* takeOver(existing.userId, provider, identity.issuer)
      return { _tag: "Linked", userId: existing.userId } as Resolution
    }
    if (!identity.emailVerified || !isAsciiEmail(identity.email)) {
      return { _tag: "Refused", reason: "needs_admin" } as Resolution
    }
    const invite = yield* identities.lockActiveInviteByEmail(email)
    if (
      invite === undefined ||
      inviteStatus(invite, new Date()) !== "active" ||
      !(yield* inviterStillAllowed(invite))
    ) {
      return { _tag: "Refused", reason: "needs_admin" } as Resolution
    }
    const name = identity.name?.trim() || email.split("@")[0] || email
    const userId = yield* createAccount({
      name,
      email,
      role: invite.role,
      invitedBy: invite.createdBy,
      linkedBy: "invite",
      identity: { provider, issuer: identity.issuer, subject: identity.subject },
    }).pipe(Effect.orDie)
    yield* store.markEmailProven(userId, new Date())
    yield* applyInvite(invite, userId, name).pipe(
      Effect.provideService(CurrentActor, { _tag: "system", reason: "auth" }),
    )
    return { _tag: "Linked", userId } as Resolution
  })
