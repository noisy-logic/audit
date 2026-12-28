/**
 * Links made by hand, and the person's own view of their links.
 *
 * Linking or unlinking someone follows the escalation rules of any act on a person:
 * `members.manage`, holding every permission they hold, only the owner for an admin, and nobody
 * for the owner but the owner. A built-in link always names the account itself as its subject.
 *
 * A link is a way into the account, so one made by anyone but the owner is a proposal: it signs
 * nobody in until the person confirms it from their own session, or the owner confirms it with a
 * proof. The owner's own links need that proof up front. The person and the owner hear of every
 * link. When the person later holds more than a member (a promotion, a role, a team, ownership),
 * links an admin made and the owner never confirmed end, with the sessions that came through them.
 */
import { withdrawAccess } from "../contributions.ts"
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { BUILTIN_PROVIDER, type LinkIdentityInput } from "@audit/domain/auth/schema"
import { Conflict, Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { type UserId, UserId as UserIdSchema } from "@audit/domain/ids"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { CurrentSession } from "../identity/sessions.ts"
import { notify } from "../notifications/notify.ts"
import { requireCoversPerson } from "../roles/guard.ts"
import { emit, record } from "../trail.ts"
import { holdsOnlyMemberDefaults } from "./linking.ts"
import { AuthStore, type LinkRecord } from "./ports.ts"
import { consumeProof } from "./reauth.ts"

const isOwner = Effect.gen(function* () {
  const actor = yield* CurrentActor
  return actor._tag === "user" && actor.role === "owner"
})

/**
 * `linking`: the owner's links take effect at once, so they always need a proof; anyone else's
 * are proposals. Removing a link needs one only for someone holding more than a member.
 */
const guardTarget = (userId: UserId, action: string, proof: string | undefined, linking: boolean) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor
    const target = (yield* (yield* AuthStore).listCandidates()).find(
      (person) => person.userId === userId,
    )
    if (target === undefined) return yield* new NotFound({ entity: "member", id: userId })
    const owner = yield* isOwner
    if ((target.role === "owner" || target.role === "admin") && !owner) {
      return yield* new Forbidden({ action, message: "Only the owner links an admin or the owner" })
    }
    if (actorUserId(actor) !== userId) yield* requireCoversPerson(action, userId)
    if ((linking && owner) || !(yield* holdsOnlyMemberDefaults(userId))) {
      yield* consumeProof(proof, "identity.link")
    }
  })

const membersChanged = (userId: UserId) =>
  Effect.gen(function* () {
    yield* emit({
      _tag: "MembersChanged",
      userId,
      entityId: userId,
      projectId: null,
      actorId: actorUserId(yield* CurrentActor),
      version: null,
    })
  })

/** The person and every active owner hear that a sign-in was linked to the person's account. */
const tellAboutLink = (userId: UserId, provider: string) =>
  Effect.gen(function* () {
    const owners = (yield* (yield* AuthStore).listCandidates()).filter(
      (candidate) => candidate.role === "owner" && candidate.deactivatedAt === null,
    )
    for (const recipient of new Set([userId, ...owners.map((owner) => owner.userId)])) {
      yield* notify({
        userId: recipient,
        kind: "identity_linked",
        entityId: userId,
        projectId: null,
        // Named in the text: "A sign-in at <provider> was linked to <person>'s account".
        actorId: userId,
        payload: { title: provider },
        groupKey: `identity_linked:${userId}`,
      })
    }
  })

const toView = (link: LinkRecord) => ({
  id: link.id,
  provider: link.provider,
  issuer: link.issuer,
  subject: link.subject,
  linkedBy: link.linkedBy,
  confirmedAt: link.confirmedAt,
  confirmedBy: link.confirmedBy,
  createdAt: link.createdAt,
})

export const listIdentityLinks = (userId: UserId) =>
  Effect.gen(function* () {
    yield* (yield* Authz).requireCapability("members.manage")
    return (yield* (yield* AuthStore).listLinks(userId)).map(toView)
  })

export const linkIdentity = Command.make("auth.identity_linked", {
  input: Schema.Struct({
    userId: UserIdSchema,
    link: Schema.Any,
    proof: Schema.UndefinedOr(Schema.String),
  }),
  output: Schema.Void,
  idempotent: false,
  authorize: () =>
    Effect.gen(function* () {
      yield* (yield* Authz).requireCapability("members.manage")
    }),
  run: ({ userId, link, proof }) =>
    Effect.gen(function* () {
      const input = link as LinkIdentityInput
      // The built-in provider's subject is the account: any other would hand one account's
      // password to another.
      if (input.provider === BUILTIN_PROVIDER && input.subject !== userId) {
        return yield* new ValidationError({
          message: "A built-in sign-in can only be linked to its own account",
          field: "subject",
        })
      }
      yield* guardTarget(userId, "auth.identity_linked", proof, true)
      const owner = yield* isOwner
      const actorId = actorUserId(yield* CurrentActor)
      yield* (yield* AuthStore)
        .insertLink({
          provider: input.provider,
          issuer: input.issuer,
          subject: input.subject,
          userId,
          linkedBy: "admin",
          linkedByUser: actorId,
          ...(owner
            ? { confirmedAt: new Date(), confirmedBy: "owner" as const }
            : { confirmedAt: null, confirmedBy: null }),
        })
        .pipe(
          Effect.catchTag("UniqueViolation", () =>
            Effect.fail(
              new Conflict({
                message: "That sign-in, or this person at that provider, is already linked",
              }),
            ),
          ),
        )
      yield* record({
        action: "auth.identity_linked",
        entityId: userId,
        entityType: "user",
        details: {
          provider: input.provider,
          issuer: input.issuer,
          subject: input.subject,
          confirmed: owner,
        },
      })
      yield* tellAboutLink(userId, input.provider)
      yield* membersChanged(userId)
    }),
})

/**
 * An account keeps at least one sign-in that works: without one nobody can ever sign in to it
 * again, and a password reset cannot tell whose it is. Deactivating is the way to shut someone out.
 */
const requireAnotherSignIn = (link: LinkRecord, self: boolean) =>
  Effect.gen(function* () {
    const others = (yield* (yield* AuthStore).listLinks(link.userId)).filter(
      (other) => other.id !== link.id && other.confirmedAt !== null,
    )
    if (others.length > 0) return
    return yield* new Conflict({
      message: self
        ? "This is your only sign-in, so it cannot be removed"
        : "This is the member's only sign-in. Deactivate the member instead",
    })
  })

const findOwnLink = (userId: UserId, linkId: string) =>
  Effect.gen(function* () {
    const link = yield* (yield* AuthStore).findLink(linkId)
    if (link === undefined || link.userId !== userId) {
      return yield* new NotFound({ entity: "identity link", id: linkId })
    }
    return link
  })

/** The owner confirms a proposed link, with a proof. */
export const confirmIdentityLink = Command.make("auth.identity_link_confirmed", {
  input: Schema.Struct({
    userId: UserIdSchema,
    linkId: Schema.String,
    proof: Schema.UndefinedOr(Schema.String),
  }),
  output: Schema.Void,
  idempotent: false,
  authorize: () =>
    Effect.gen(function* () {
      if (!(yield* isOwner)) {
        return yield* new Forbidden({
          action: "auth.identity_link_confirmed",
          message: "Only the person or the owner confirms a link",
        })
      }
    }),
  run: ({ userId, linkId, proof }) =>
    Effect.gen(function* () {
      const link = yield* findOwnLink(userId, linkId)
      yield* consumeProof(proof, "identity.link")
      yield* (yield* AuthStore).confirmLink(link.id, "owner", new Date())
      yield* record({
        action: "auth.identity_link_confirmed",
        entityId: userId,
        entityType: "user",
        details: {
          provider: link.provider,
          issuer: link.issuer,
          subject: link.subject,
          by: "owner",
        },
      })
      yield* membersChanged(userId)
    }),
})

/** Removes a link; the person's sessions end, since one of them may have come through it. */
export const unlinkIdentity = Command.make("auth.identity_unlinked", {
  input: Schema.Struct({
    userId: UserIdSchema,
    linkId: Schema.String,
    proof: Schema.UndefinedOr(Schema.String),
  }),
  output: Schema.Void,
  idempotent: false,
  authorize: () =>
    Effect.gen(function* () {
      yield* (yield* Authz).requireCapability("members.manage")
    }),
  run: ({ userId, linkId, proof }) =>
    Effect.gen(function* () {
      const store = yield* AuthStore
      const link = yield* findOwnLink(userId, linkId)
      yield* guardTarget(link.userId, "auth.identity_unlinked", proof, false)
      yield* requireAnotherSignIn(link, false)
      yield* store.removeLink(link, new Date())
      // The built-in subject is the account: without its link its password, passkeys and second
      // factor are dead weight, and nothing may link it again from them.
      if (link.provider === BUILTIN_PROVIDER) {
        yield* store.revokeCredentials(link.userId)
        yield* withdrawAccess(link.userId)
      }
      yield* store.revokeUserSessions(link.userId, new Date())
      yield* record({
        action: "auth.identity_unlinked",
        entityId: link.userId,
        entityType: "user",
        details: { provider: link.provider, issuer: link.issuer, subject: link.subject },
      })
      yield* membersChanged(link.userId)
    }),
})

/** The signed-in person, from a full session that has passed any second factor it needs. */
const self = (action: string) =>
  Effect.gen(function* () {
    const userId = actorUserId(yield* CurrentActor)
    const session = yield* CurrentSession
    if (userId === null || session.scope !== "full" || session.twoFactorRequired) {
      return yield* new Forbidden({ action, message: "Only from your own full session" })
    }
    return userId as UserId
  })

export const listOwnIdentityLinks = Effect.gen(function* () {
  const userId = yield* self("auth.identity_links")
  return (yield* (yield* AuthStore).listLinks(userId)).map(toView)
})

/** The person confirms a link proposed for them. */
export const confirmOwnIdentityLink = Command.make("auth.identity_link_confirmed", {
  input: Schema.String,
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.asVoid(self("auth.identity_link_confirmed")),
  run: (linkId) =>
    Effect.gen(function* () {
      const userId = yield* self("auth.identity_link_confirmed")
      const link = yield* findOwnLink(userId, linkId)
      if (link.confirmedAt !== null) return
      yield* (yield* AuthStore).confirmLink(link.id, "person", new Date())
      yield* record({
        action: "auth.identity_link_confirmed",
        entityId: userId,
        entityType: "user",
        details: {
          provider: link.provider,
          issuer: link.issuer,
          subject: link.subject,
          by: "person",
        },
      })
      yield* tellAboutLink(userId, link.provider)
    }),
})

/** The person removes one of their links; the sessions that came through it end. */
export const removeOwnIdentityLink = Command.make("auth.identity_unlinked", {
  input: Schema.String,
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.asVoid(self("auth.identity_unlinked")),
  run: (linkId) =>
    Effect.gen(function* () {
      const store = yield* AuthStore
      const userId = yield* self("auth.identity_unlinked")
      const link = yield* findOwnLink(userId, linkId)
      yield* requireAnotherSignIn(link, true)
      yield* store.removeLink(link, new Date())
      if (link.provider === BUILTIN_PROVIDER) {
        yield* store.revokeCredentials(userId)
        yield* withdrawAccess(userId)
      }
      const ended = yield* store.revokeLinkSessions(userId, link, new Date())
      yield* record({
        action: "auth.identity_unlinked",
        entityId: userId,
        entityType: "user",
        details: { provider: link.provider, issuer: link.issuer, subject: link.subject },
      })
      if (ended.length > 0) {
        yield* emit({
          _tag: "SessionsEnded",
          userIds: [userId],
          entityId: null,
          projectId: null,
          actorId: userId,
          version: null,
        })
      }
    }),
})

/**
 * After someone's rights grew: links an admin made for anyone now holding more than a member, and
 * the owner never confirmed, end with the sessions that came through them. Run in the transaction
 * that changed the rights.
 */
export const endProposedLinks = (userIds: Iterable<UserId>) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const now = new Date()
    const ended: Array<UserId> = []
    for (const userId of new Set(userIds)) {
      if (yield* holdsOnlyMemberDefaults(userId)) continue
      const links = yield* store.deleteProposedLinks(userId)
      if (links.length === 0) continue
      for (const link of links) {
        yield* store.revokeLinkSessions(userId, link, now)
        yield* record({
          action: "auth.identity_unlinked",
          entityId: userId,
          entityType: "user",
          details: {
            provider: link.provider,
            issuer: link.issuer,
            subject: link.subject,
            reason: "promoted",
          },
        })
      }
      ended.push(userId)
    }
    if (ended.length > 0) {
      yield* emit({
        _tag: "SessionsEnded",
        userIds: ended,
        entityId: null,
        projectId: null,
        actorId: actorUserId(yield* CurrentActor),
        version: null,
      })
    }
  })
