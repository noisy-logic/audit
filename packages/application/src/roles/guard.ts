/**
 * The escalation rules: nobody gives a permission they do not hold (through a role, a built-in role
 * change, an invite or a team), and nobody acts on a person who holds a permission they do not.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { Forbidden } from "@audit/domain/errors"
import type { TeamId, UserId } from "@audit/domain/ids"
import {
  type Grant,
  heldPermissions,
  ignoredReason,
  missing,
  type PermissionAt,
  resolveRights,
  type Rights,
} from "@audit/domain/permissions"
import type { WorkspaceRole } from "@audit/domain/roles"
import { Effect } from "effect"
import { Authz } from "../authz.ts"
import { RoleStore } from "./ports.ts"

const describe = ({ permission, projectId }: PermissionAt) =>
  projectId === null ? permission : `${permission} on project ${projectId}`

/** Fails unless the actor holds each of `needed` where it is needed. The system holds everything. */
export const requireHoldsAll = (action: string, needed: Iterable<PermissionAt>, why: string) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor
    if (actor._tag === "system") return
    const userId = actorUserId(actor) as UserId
    const rights = yield* (yield* Authz).rights(userId)
    const lacking = rights === null ? [...needed] : missing(rights, needed)
    if (lacking.length === 0) return
    return yield* new Forbidden({
      action,
      message: `${why}: you do not hold ${lacking.map(describe).join(", ")}`,
    })
  })

/** A member's rights, deactivated or not; `null` for someone who is not a member. */
export const memberRights = (userId: UserId) =>
  Effect.gen(function* () {
    const found = yield* (yield* RoleStore).memberGrants(userId)
    return found === null ? null : resolveRights(found.role, found.grants)
  })

/**
 * Acting on a person (changing their role, resetting their password or second factor, signing them
 * out everywhere, deactivating or reactivating them) needs every permission they hold, so a
 * custom role can never be used to take over someone with more rights.
 */
export const requireCoversPerson = (action: string, userId: UserId) =>
  Effect.gen(function* () {
    const target = yield* memberRights(userId)
    if (target === null) return
    yield* requireHoldsAll(action, heldPermissions(target), "They hold permissions you do not")
  })

/** What a built-in role holds by default, where its component is active. */
export const builtInDefaults = (role: WorkspaceRole) =>
  Effect.gen(function* () {
    const permissions = yield* (yield* RoleStore).listPermissions()
    return permissions
      .filter((permission) => permission.active && permission.defaultRoles.includes(role))
      .map((permission): PermissionAt => ({ permission: permission.id, projectId: null }))
  })

/**
 * What joining `teamIds` would give someone of built-in role `role`: each permission of each role
 * assigned to those teams, where it applies, leaving out what resolution ignores (inactive
 * components, a guest's workspace-wide roles).
 */
export const teamNeeds = (teamIds: ReadonlyArray<TeamId>, role: WorkspaceRole) =>
  Effect.gen(function* () {
    if (teamIds.length === 0) return []
    const store = yield* RoleStore
    const registry = new Map(
      (yield* store.listPermissions()).map((permission) => [permission.id, permission]),
    )
    const roles = new Map((yield* store.listRoles()).map((found) => [found.id, found]))
    const needs: Array<PermissionAt> = []
    for (const teamId of teamIds) {
      for (const assignment of yield* store.listAssignments({ teamId })) {
        for (const permission of roles.get(assignment.roleId)?.permissions ?? []) {
          const definition = registry.get(permission)
          if (definition === undefined) continue
          const grant: Grant = {
            permission,
            scope: definition.scope,
            active: definition.active,
            projectId: assignment.projectId,
            assignment: { id: assignment.id, roleId: assignment.roleId, teamId },
          }
          if (ignoredReason(role, grant) === null) {
            needs.push({ permission, projectId: assignment.projectId })
          }
        }
      }
    }
    return needs
  })

/** Whether `rights` hold everything in `needed`. */
export const holdsAll = (rights: Rights, needed: Iterable<PermissionAt>) =>
  missing(rights, needed).length === 0
