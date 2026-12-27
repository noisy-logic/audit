/**
 * Custom roles, role assignments and the roles and permissions components register. Every change
 * leaves an audit entry with what was before and after, and a `RolesChanged` event naming the
 * people whose rights it may change, whose live connections then re-authorise.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { Conflict, Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import type { TeamId, UserId } from "@audit/domain/ids"
import {
  componentPermission,
  type Permission,
  type PermissionAt,
  type PermissionDeclaration,
  PermissionScope,
  projectAssignmentProblem,
  rolePermissionsProblem,
} from "@audit/domain/permissions"
import { WorkspaceRole } from "@audit/domain/roles"
import {
  AssignRoleInput,
  COMPONENT_ROLE,
  CreateRoleInput,
  LocalizedText,
  RoleAssignment,
  RoleAssignmentId,
  UpdateRoleInput,
} from "@audit/domain/roles/schema"
import { Effect, Schema } from "effect"
import { endProposedLinks } from "../auth/links.ts"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { IdentityStore } from "../identity/ports.ts"
import { newId } from "../shared/ids.ts"
import { emit, nothingChanged, record } from "../trail.ts"
import { requireHoldsAll } from "./guard.ts"
import { RoleStore } from "./ports.ts"

const requireCapability = (capability: "roles.manage" | "components.manage") =>
  Effect.gen(function* () {
    yield* (yield* Authz).requireCapability(capability)
  })

const rolesChanged = (userIds: Iterable<UserId>) =>
  Effect.gen(function* () {
    // Whoever now holds more than a member loses the links an admin made for them.
    const ids = [...new Set(userIds)]
    yield* endProposedLinks(ids)
    yield* emit({
      _tag: "RolesChanged",
      userIds: ids,
      entityId: null,
      projectId: null,
      actorId: actorUserId(yield* CurrentActor),
      version: null,
    })
  })

const registry = Effect.gen(function* () {
  const permissions = yield* (yield* RoleStore).listPermissions()
  return new Map(permissions.map((permission) => [permission.id as string, permission]))
})

const invalid = (message: string, field: string) => new ValidationError({ message, field })

const nameTaken = () => Effect.fail(new Conflict({ message: "Another role already has this name" }))

const workspaceWide = (permissions: ReadonlyArray<Permission>): ReadonlyArray<PermissionAt> =>
  permissions.map((permission) => ({ permission, projectId: null }))

const added = (before: ReadonlyArray<Permission>, after: ReadonlyArray<Permission>) =>
  after.filter((permission) => !before.includes(permission))

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((permission) => b.includes(permission))

const lockCustomRole = (roleId: string) =>
  Effect.gen(function* () {
    const role = yield* (yield* RoleStore).lockRole(roleId)
    if (role === undefined) return yield* new NotFound({ entity: "role", id: roleId })
    if (role.kind !== "custom") {
      return yield* new Forbidden({
        action: "role.update",
        message: "Only custom roles can be changed; a component's roles change with it",
      })
    }
    return role
  })

const sorted = (permissions: ReadonlyArray<Permission>) => permissions.toSorted()

export const createRole = Command.make("role.created", {
  input: CreateRoleInput,
  output: Schema.String,
  authorize: () => requireCapability("roles.manage"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const problem = rolePermissionsProblem(
        { kind: "custom", componentId: null },
        input.permissions,
        yield* registry,
      )
      if (problem !== null) return yield* invalid(problem, "permissions")
      // A role nobody holds yet grants nothing, but whoever makes it could assign it next.
      yield* requireHoldsAll(
        "role.created",
        workspaceWide(input.permissions),
        "A role you make holds only what you hold",
      )
      const roleId = yield* newId<string>()
      const name = { en: input.name }
      const description = { en: input.description ?? "" }
      yield* store
        .insertRole({
          id: roleId,
          kind: "custom",
          componentId: null,
          name,
          description,
          createdBy: actorUserId(yield* CurrentActor),
        })
        .pipe(Effect.catchTag("UniqueViolation", nameTaken))
      yield* store.setRolePermissions(roleId, input.permissions)
      yield* record({
        action: "role.created",
        details: { roleId },
        diff: {
          name: [null, input.name],
          description: [null, description.en],
          permissions: [null, sorted(input.permissions)],
        },
      })
      yield* rolesChanged([])
      return roleId
    }),
})

export const updateRole = Command.make("role.updated", {
  input: UpdateRoleInput,
  output: Schema.Void,
  authorize: () => requireCapability("roles.manage"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const before = yield* lockCustomRole(input.roleId)
      const permissions = input.permissions ?? before.permissions
      const changes: Record<string, readonly [unknown, unknown]> = {}
      if (input.name !== undefined && input.name !== before.name.en) {
        changes.name = [before.name.en, input.name]
      }
      if (input.description !== undefined && input.description !== before.description.en) {
        changes.description = [before.description.en, input.description]
      }
      if (!sameSet(before.permissions, permissions)) {
        const problem = rolePermissionsProblem(
          { kind: "custom", componentId: null },
          permissions,
          yield* registry,
        )
        if (problem !== null) return yield* invalid(problem, "permissions")
        // Whoever edits a role, assigned or not, adds only what they hold.
        yield* requireHoldsAll(
          "role.updated",
          workspaceWide(added(before.permissions, permissions)),
          "You can add to a role only what you hold",
        )
        changes.permissions = [sorted(before.permissions), sorted(permissions)]
      }
      if (Object.keys(changes).length === 0) return yield* nothingChanged
      yield* store
        .updateRole(input.roleId, {
          ...(input.name === undefined ? {} : { name: { en: input.name } }),
          ...(input.description === undefined ? {} : { description: { en: input.description } }),
        })
        .pipe(Effect.catchTag("UniqueViolation", nameTaken))
      if (changes.permissions !== undefined) {
        yield* store.setRolePermissions(input.roleId, permissions)
      }
      yield* record({
        action: "role.updated",
        details: { roleId: input.roleId },
        diff: changes,
      })
      yield* rolesChanged(
        changes.permissions === undefined ? [] : yield* store.holders([input.roleId]),
      )
    }),
})

export const deleteRole = Command.make("role.deleted", {
  input: Schema.String,
  output: Schema.Void,
  authorize: () => requireCapability("roles.manage"),
  run: (roleId) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const before = yield* lockCustomRole(roleId)
      const holders = yield* store.holders([roleId])
      const assignments = yield* store.listAssignments({ roleId })
      yield* store.deleteRole(roleId)
      yield* record({
        action: "role.deleted",
        details: { roleId, assignmentIds: assignments.map((assignment) => assignment.id) },
        diff: {
          name: [before.name.en, null],
          permissions: [sorted(before.permissions), null],
        },
      })
      yield* rolesChanged(holders)
    }),
})

/** The person or team an assignment names, checked to exist. */
const principalOf = (input: AssignRoleInput) =>
  Effect.gen(function* () {
    const identity = yield* IdentityStore
    if ((input.userId === undefined) === (input.teamId === undefined)) {
      return yield* invalid("Give the role to one person or one team", "userId")
    }
    if (input.userId !== undefined) {
      const role = yield* identity.findMemberRole(input.userId)
      if (role === undefined) return yield* new NotFound({ entity: "member", id: input.userId })
      return { userId: input.userId, teamId: null, memberRole: role } as const
    }
    const teamId = input.teamId as TeamId
    if (!(yield* identity.teamExists(teamId))) {
      return yield* new NotFound({ entity: "team", id: teamId })
    }
    return { userId: null, teamId, memberRole: null } as const
  })

export const assignRole = Command.make("role.assigned", {
  input: AssignRoleInput,
  output: RoleAssignment,
  authorize: () => requireCapability("roles.manage"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const role = yield* store.lockRole(input.roleId)
      if (role === undefined) return yield* new NotFound({ entity: "role", id: input.roleId })
      const principal = yield* principalOf(input)
      const projectId = input.projectId ?? null
      if (projectId !== null) {
        const found = yield* (yield* IdentityStore).listExistingProjects([projectId])
        if (found.length === 0) return yield* new NotFound({ entity: "project", id: projectId })
        const problem = projectAssignmentProblem(role.permissions, yield* registry)
        if (problem !== null) return yield* invalid(problem, "projectId")
      } else if (principal.memberRole === "guest") {
        // Resolution ignores it anyway (a guest who joins a team with such a role gets nothing
        // from it); refusing it here keeps the admin screen honest.
        return yield* invalid("Guests hold roles only on projects, never workspace-wide", "userId")
      }
      yield* requireHoldsAll(
        "role.assigned",
        role.permissions.map((permission) => ({ permission, projectId })),
        "You can give only what you hold",
      )
      const assignment = yield* store
        .insertAssignment({
          roleId: role.id,
          userId: principal.userId,
          teamId: principal.teamId,
          projectId,
          assignedBy: actorUserId(yield* CurrentActor),
        })
        .pipe(
          Effect.catchTag("UniqueViolation", () =>
            Effect.fail(new Conflict({ message: "This role is already given there" })),
          ),
        )
      yield* record({
        action: "role.assigned",
        entityId: principal.userId ?? principal.teamId,
        entityType: principal.userId === null ? "team" : "user",
        projectId,
        details: { assignmentId: assignment.id, roleId: role.id },
        diff: { [role.id]: [null, projectId ?? "workspace"] },
      })
      yield* rolesChanged(
        principal.userId === null ? yield* store.teamMembers(principal.teamId) : [principal.userId],
      )
      return assignment
    }),
})

export const unassignRole = Command.make("role.unassigned", {
  input: RoleAssignmentId,
  output: Schema.Void,
  authorize: () => requireCapability("roles.manage"),
  run: (assignmentId) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const removed = yield* store.deleteAssignment(assignmentId)
      if (removed === undefined) {
        return yield* new NotFound({ entity: "role assignment", id: assignmentId })
      }
      yield* record({
        action: "role.unassigned",
        entityId: removed.userId ?? removed.teamId,
        entityType: removed.userId === null ? "team" : "user",
        projectId: removed.projectId,
        details: { assignmentId, roleId: removed.roleId },
        diff: { [removed.roleId]: [removed.projectId ?? "workspace", null] },
      })
      yield* rolesChanged(
        removed.userId === null
          ? yield* store.teamMembers(removed.teamId as TeamId)
          : [removed.userId],
      )
    }),
})

/**
 * Applies a component update's widening of an assigned role, which waits for the owner (who
 * manages components) until then.
 */
export const confirmRoleUpdate = Command.make("role.update_confirmed", {
  input: Schema.String,
  output: Schema.Void,
  authorize: () => requireCapability("components.manage"),
  run: (roleId) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const role = yield* store.lockRole(roleId)
      if (role === undefined) return yield* new NotFound({ entity: "role", id: roleId })
      const pending = role.pendingPermissions
      if (pending === null) return yield* new Conflict({ message: "Nothing waits to be confirmed" })
      yield* requireHoldsAll(
        "role.update_confirmed",
        workspaceWide(added(role.permissions, pending)),
        "You can add to a role only what you hold",
      )
      yield* store.setRolePermissions(roleId, pending)
      yield* store.updateRole(roleId, { pendingPermissions: null }).pipe(Effect.orDie)
      yield* record({
        action: "role.update_confirmed",
        details: { roleId },
        diff: { permissions: [sorted(role.permissions), sorted(pending)] },
      })
      yield* rolesChanged(yield* store.holders([roleId]))
    }),
})

// --- What components register ---------------------------------------------------

const PermissionDeclarationSchema = Schema.Struct({
  name: Schema.String,
  scope: PermissionScope,
  grantable: Schema.Boolean,
  defaultRoles: Schema.Array(WorkspaceRole),
  title: LocalizedText,
  description: LocalizedText,
})

const RoleDeclarationSchema = Schema.Struct({
  name: Schema.String,
  title: LocalizedText,
  description: LocalizedText,
  /** Names of this component's own permissions. */
  permissions: Schema.Array(Schema.String),
})

export const ComponentAccess = Schema.Struct({
  componentId: Schema.String,
  permissions: Schema.Array(PermissionDeclarationSchema),
  roles: Schema.Array(RoleDeclarationSchema),
})
export type ComponentAccess = typeof ComponentAccess.Type

/**
 * Writes what a component declares: its permissions (`<component>:<name>`) and its roles over them.
 * Run by the component runtime each time the component registers, so it is a no-op when nothing
 * changed. Permissions and roles it no longer declares go (and their grants with them). A role
 * that is assigned and would gain permissions keeps what it held until the owner confirms the
 * rest (`confirmRoleUpdate`); losing permissions applies at once. Everything stays inert while the
 * component is not enabled, and goes when it is purged.
 */
export const registerComponentAccess = Command.make("component.access_registered", {
  input: ComponentAccess,
  output: Schema.Void,
  authorize: () => requireCapability("components.manage"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* RoleStore
      const { componentId } = input
      const definitions = yield* Effect.forEach(input.permissions, (declaration) => {
        const result = componentPermission(componentId, declaration as PermissionDeclaration)
        return typeof result === "string"
          ? Effect.fail(invalid(result, "permissions"))
          : Effect.succeed({
              definition: result,
              title: declaration.title,
              description: declaration.description,
            })
      })
      const before = (yield* store.listPermissions()).filter(
        (permission) => permission.componentId === componentId,
      )
      const declared = new Set<string>(definitions.map(({ definition }) => definition.id))
      const dropped = before.filter((permission) => !declared.has(permission.id))
      // Read before the rows go: the cascade takes the role grants with them.
      const affected = new Set<UserId>(
        yield* store.permissionHolders(dropped.map((permission) => permission.id)),
      )
      let changed = dropped.length > 0
      for (const { definition, title, description } of definitions) {
        const old = before.find((permission) => permission.id === definition.id)
        if (
          old === undefined ||
          old.scope !== definition.scope ||
          old.grantable !== definition.grantable ||
          !sameSet(old.defaultRoles, definition.defaultRoles) ||
          JSON.stringify([old.title, old.description]) !== JSON.stringify([title, description])
        ) {
          changed = true
          yield* record({
            action: "permission.registered",
            details: { permission: definition.id, componentId },
            diff: {
              scope: [old?.scope ?? null, definition.scope],
              grantable: [old?.grantable ?? null, definition.grantable],
              defaultRoles: [old?.defaultRoles ?? null, definition.defaultRoles],
            },
          })
        }
      }
      for (const permission of dropped) {
        yield* record({
          action: "permission.removed",
          details: { permission: permission.id, componentId },
          diff: { defaultRoles: [permission.defaultRoles, null] },
        })
      }
      yield* store.syncComponentPermissions(componentId, definitions)

      const permissions = yield* registry
      const roles = (yield* store.listRoles()).filter((role) => role.componentId === componentId)
      const declaredRoles = new Set<string>()
      for (const declaration of input.roles) {
        const roleId = `${componentId}:${declaration.name}`
        if (!COMPONENT_ROLE.test(roleId)) {
          return yield* invalid(
            `${declaration.name} must be lowercase letters, digits and _, starting with a letter`,
            "roles",
          )
        }
        declaredRoles.add(roleId)
        const wanted = [
          ...new Set(declaration.permissions.map((name) => `${componentId}:${name}` as Permission)),
        ]
        const problem = rolePermissionsProblem(
          { kind: "component", componentId },
          wanted,
          permissions,
        )
        if (problem !== null) return yield* invalid(problem, "roles")
        const existing = roles.find((role) => role.id === roleId)
        if (existing === undefined) {
          changed = true
          yield* store
            .insertRole({
              id: roleId,
              kind: "component",
              componentId,
              name: declaration.title,
              description: declaration.description,
              createdBy: null,
            })
            .pipe(Effect.orDie)
          yield* store.setRolePermissions(roleId, wanted)
          yield* record({
            action: "role.registered",
            details: { roleId, componentId },
            diff: { permissions: [null, sorted(wanted)] },
          })
          continue
        }
        // An assigned role that would gain permissions keeps what it held and loses what it no
        // longer declares; the owner confirms the rest. Otherwise the declaration applies as is.
        const waits = existing.assignmentCount > 0 && added(existing.permissions, wanted).length > 0
        const permissionsNow = waits
          ? existing.permissions.filter((permission) => wanted.includes(permission))
          : wanted
        const pending = waits ? wanted : null
        const textChanged =
          JSON.stringify([existing.name, existing.description]) !==
          JSON.stringify([declaration.title, declaration.description])
        const permissionsChanged = !sameSet(existing.permissions, permissionsNow)
        const pendingChanged =
          (existing.pendingPermissions === null) !== (pending === null) ||
          !sameSet(existing.pendingPermissions ?? [], pending ?? [])
        if (!textChanged && !permissionsChanged && !pendingChanged) continue
        changed = true
        if (permissionsChanged) {
          for (const userId of yield* store.holders([roleId])) affected.add(userId)
          yield* store.setRolePermissions(roleId, permissionsNow)
        }
        yield* store
          .updateRole(roleId, {
            name: declaration.title,
            description: declaration.description,
            pendingPermissions: pending,
          })
          .pipe(Effect.orDie)
        yield* record({
          action: waits ? "role.update_pending" : "role.registered",
          details: { roleId, componentId },
          diff: {
            ...(textChanged ? { name: [existing.name, declaration.title] } : {}),
            permissions: [sorted(existing.permissions), sorted(permissionsNow)],
            pendingPermissions: [
              existing.pendingPermissions === null ? null : sorted(existing.pendingPermissions),
              pending === null ? null : sorted(pending),
            ],
          },
        })
      }
      for (const role of roles) {
        if (declaredRoles.has(role.id)) continue
        changed = true
        for (const userId of yield* store.holders([role.id])) affected.add(userId)
        yield* store.deleteRole(role.id)
        yield* record({
          action: "role.removed",
          details: { roleId: role.id, componentId },
          diff: { permissions: [sorted(role.permissions), null] },
        })
      }
      if (!changed) return yield* nothingChanged
      // A permission added or changed reaches its holders by default role too.
      for (const userId of yield* store.componentHolders(componentId)) affected.add(userId)
      yield* rolesChanged(affected)
    }),
})
