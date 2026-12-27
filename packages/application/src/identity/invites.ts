/**
 * What accepting an invite does once the account exists, whichever way it was claimed: with a
 * built-in password on the join page, or by signing in through another provider with the
 * invited, verified address.
 */
import type { UserId } from "@audit/domain/ids"
import { Effect } from "effect"
import { Authz } from "../authz.ts"
import { notify } from "../notifications/notify.ts"
import { emit, record } from "../trail.ts"
import { IdentityStore, type InviteRecord } from "./ports.ts"

/** Must run inside the accepting command's transaction, the invite row locked. */
export const applyInvite = (invite: InviteRecord, userId: UserId, name: string) =>
  Effect.gen(function* () {
    const store = yield* IdentityStore
    const authz = yield* Authz
    if (invite.teamIds.length > 0) {
      yield* store.addTeamMemberships(userId, invite.teamIds)
    }
    for (const grant of invite.projectGrants) {
      yield* store.grantProjectAccess({
        userId,
        projectId: grant.projectId,
        role: grant.role,
        grantedBy: invite.createdBy,
      })
    }
    yield* store.incrementInviteUse(invite.id)
    yield* authz.rebuild({ userId })
    yield* record({
      action: "invite.accepted",
      entityId: userId,
      entityType: "user",
      details: {
        inviteId: invite.id,
        teamIds: invite.teamIds,
        projectGrants: invite.projectGrants,
      },
    })
    yield* emit({
      _tag: "InvitesChanged",
      entityId: null,
      projectId: null,
      actorId: userId,
      version: null,
    })
    for (const admin of yield* store.listInviteAcceptedRecipients()) {
      yield* notify({
        userId: admin,
        kind: "invite_accepted",
        entityId: userId,
        projectId: null,
        actorId: userId,
        payload: { title: name },
        groupKey: `invite_accepted:${userId}`,
      })
    }
  })
