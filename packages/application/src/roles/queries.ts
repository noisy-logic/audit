/**
 * The permission and role catalogue, assignments, and a person's effective permissions with where
 * each comes from, so the admin screen explains itself.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { NotFound } from "@audit/domain/errors"
import type { ProjectId, TeamId, UserId } from "@audit/domain/ids"
import { ignoredReason, type Rights } from "@audit/domain/permissions"
import type { WorkspaceRole } from "@audit/domain/roles"
import type {
  EffectivePermission,
  EffectivePermissions,
  IgnoredGrant,
  LocalizedText,
  OwnPermissions,
  PermissionInfo,
  PermissionSource,
  Role,
  RoleAssignment,
  RoleAssignmentId,
  RoleAssignmentsQuery,
} from "@audit/domain/roles/schema"
import { LOCALES } from "@audit/i18n"
import { translate } from "@audit/i18n/server"
import { Effect } from "effect"
import { Authz } from "../authz.ts"
import { RoleStore } from "./ports.ts"

/** A catalog message in every locale: core's titles and descriptions live in the catalogs. */
export const catalogText = (id: string): LocalizedText => {
  const text: Record<string, string> = {}
  for (const locale of LOCALES) text[locale] = translate(locale, { id })
  return text as LocalizedText
}

const BUILT_IN_ROLES: ReadonlyArray<WorkspaceRole> = ["owner", "admin", "member", "guest"]

const requireManage = Effect.gen(function* () {
  yield* (yield* Authz).requireCapability("roles.manage")
})

export const listPermissions = Effect.gen(function* () {
  yield* requireManage
  const rows = yield* (yield* RoleStore).listPermissions()
  return rows.map((row): PermissionInfo => ({
    id: row.id,
    componentId: row.componentId,
    scope: row.scope,
    grantable: row.grantable,
    defaultRoles: row.defaultRoles,
    active: row.active,
    title: row.title ?? catalogText(`permission.${row.id}.title`),
    description: row.description ?? catalogText(`permission.${row.id}.description`),
  }))
})

/** Built-in roles first (their permissions are their defaults), then components', then custom. */
export const listRoles = Effect.gen(function* () {
  yield* requireManage
  const store = yield* RoleStore
  const permissions = yield* store.listPermissions()
  const counts = yield* store.countMembers()
  const builtIn = BUILT_IN_ROLES.map((role): Role => ({
    id: role,
    kind: "builtin",
    componentId: null,
    name: catalogText(`role.${role}.name`),
    description: catalogText(`role.${role}.description`),
    permissions: permissions
      .filter((permission) => permission.defaultRoles.includes(role))
      .map((permission) => permission.id),
    pendingPermissions: null,
    assignmentCount: counts[role],
  }))
  const stored = (yield* store.listRoles()).map((role): Role => ({
    id: role.id as Role["id"],
    kind: role.kind,
    componentId: role.componentId,
    name: role.name,
    description: role.description,
    permissions: role.permissions,
    pendingPermissions: role.pendingPermissions,
    assignmentCount: role.assignmentCount,
  }))
  return [...builtIn, ...stored]
})

export const listAssignments = (query: RoleAssignmentsQuery) =>
  Effect.gen(function* () {
    yield* requireManage
    const rows = yield* (yield* RoleStore).listAssignments({
      ...(query.roleId === undefined ? {} : { roleId: query.roleId }),
      ...(query.userId === undefined ? {} : { userId: query.userId }),
      ...(query.teamId === undefined ? {} : { teamId: query.teamId }),
    })
    return rows.map((row): RoleAssignment => ({ ...row, roleId: row.roleId as Role["id"] }))
  })

/**
 * What `userId` may do, each permission with every grant that gives it, and the grants that reach
 * them but give nothing (and why). Their own, or anyone's with `roles.manage`.
 */
export const effectivePermissions = (userId: UserId) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor
    if (actorUserId(actor) !== userId) yield* requireManage
    const found = yield* (yield* RoleStore).memberGrants(userId)
    if (found === null) return yield* new NotFound({ entity: "member", id: userId })
    const byKey = new Map<string, { at: EffectivePermission; sources: Array<PermissionSource> }>()
    const ignored: Array<IgnoredGrant> = []
    for (const grant of found.grants) {
      const reason = ignoredReason(found.role, grant)
      if (reason !== null) {
        ignored.push({
          assignmentId: (grant.assignment?.id ?? null) as RoleAssignmentId | null,
          roleId: (grant.assignment?.roleId ?? found.role) as Role["id"],
          permission: grant.permission,
          projectId: grant.projectId as ProjectId | null,
          reason,
        })
        continue
      }
      const key = `${grant.permission}@${grant.projectId ?? ""}`
      let entry = byKey.get(key)
      if (entry === undefined) {
        const sources: Array<PermissionSource> = []
        entry = {
          sources,
          at: {
            permission: grant.permission,
            projectId: grant.projectId as ProjectId | null,
            sources,
          },
        }
        byKey.set(key, entry)
      }
      entry.sources.push(
        grant.assignment === null
          ? { _tag: "BuiltIn", role: found.role }
          : {
              _tag: "Assigned",
              assignmentId: grant.assignment.id as RoleAssignmentId,
              roleId: grant.assignment.roleId as Role["id"],
              teamId: grant.assignment.teamId as TeamId | null,
            },
      )
    }
    return {
      userId,
      role: found.role,
      permissions: [...byKey.values()].map((entry) => entry.at),
      ignored,
    } satisfies EffectivePermissions
  })

/** Resolved rights as the session sends them to the client. */
export const ownPermissions = (rights: Rights): OwnPermissions => ({
  workspace: [...rights.workspace].toSorted(),
  projects: [...rights.projects].map(([projectId, set]) => ({
    projectId: projectId as ProjectId,
    permissions: [...set].toSorted(),
  })),
})
