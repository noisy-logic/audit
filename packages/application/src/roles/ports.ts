/** The data port of permissions, roles and their assignments. */
import type { ProjectId, TeamId, UserId } from "@audit/domain/ids"
import type { Grant, Permission, PermissionDefinition } from "@audit/domain/permissions"
import type { WorkspaceRole } from "@audit/domain/roles"
import type { LocalizedText, RoleAssignmentId } from "@audit/domain/roles/schema"
import { Context, type Effect } from "effect"
import type { UniqueViolation } from "../shared/persistence.ts"

export interface PermissionRecord extends PermissionDefinition {
  /** A component's; `null` for core's, which the message catalogs title. */
  readonly title: LocalizedText | null
  readonly description: LocalizedText | null
  /** `false` while its component is installed but not enabled. */
  readonly active: boolean
}

export interface RoleRecord {
  readonly id: string
  readonly kind: "component" | "custom"
  readonly componentId: string | null
  readonly name: LocalizedText
  readonly description: LocalizedText
  readonly permissions: ReadonlyArray<Permission>
  readonly pendingPermissions: ReadonlyArray<Permission> | null
  readonly assignmentCount: number
}

export interface AssignmentRecord {
  readonly id: RoleAssignmentId
  readonly roleId: string
  readonly userId: UserId | null
  readonly teamId: TeamId | null
  readonly projectId: ProjectId | null
  readonly assignedBy: UserId | null
  readonly createdAt: Date
}

export interface NewRole {
  readonly id: string
  readonly kind: "component" | "custom"
  readonly componentId: string | null
  readonly name: LocalizedText
  readonly description: LocalizedText
  readonly createdBy: UserId | null
}

export interface RoleStoreShape {
  readonly listPermissions: () => Effect.Effect<ReadonlyArray<PermissionRecord>>
  /**
   * `AccessStore.grants` for a member whether or not they are deactivated (what they would hold
   * again on reactivation); `null` for someone who is not a member.
   */
  readonly memberGrants: (userId: UserId) => Effect.Effect<{
    readonly role: WorkspaceRole
    readonly grants: ReadonlyArray<Grant>
  } | null>
  /** Active members per built-in role. */
  readonly countMembers: () => Effect.Effect<Readonly<Record<WorkspaceRole, number>>>
  readonly listRoles: () => Effect.Effect<ReadonlyArray<RoleRecord>>
  /** Locks the role's row for the rest of the transaction. */
  readonly lockRole: (roleId: string) => Effect.Effect<RoleRecord | undefined>
  /** Fails with `UniqueViolation` when a custom role already has the name. */
  readonly insertRole: (role: NewRole) => Effect.Effect<void, UniqueViolation>
  /** Fails with `UniqueViolation` when a custom role already has the name. */
  readonly updateRole: (
    roleId: string,
    changes: {
      readonly name?: LocalizedText
      readonly description?: LocalizedText
      readonly pendingPermissions?: ReadonlyArray<Permission> | null
    },
  ) => Effect.Effect<void, UniqueViolation>
  readonly setRolePermissions: (
    roleId: string,
    permissions: ReadonlyArray<Permission>,
  ) => Effect.Effect<void>
  /** Its assignments go with it. */
  readonly deleteRole: (roleId: string) => Effect.Effect<void>
  readonly listAssignments: (filter: {
    readonly roleId?: string
    readonly userId?: UserId
    readonly teamId?: TeamId
  }) => Effect.Effect<ReadonlyArray<AssignmentRecord>>
  /** Fails with `UniqueViolation` when the same assignment exists. */
  readonly insertAssignment: (assignment: {
    readonly roleId: string
    readonly userId: UserId | null
    readonly teamId: TeamId | null
    readonly projectId: ProjectId | null
    readonly assignedBy: UserId | null
  }) => Effect.Effect<AssignmentRecord, UniqueViolation>
  readonly deleteAssignment: (id: RoleAssignmentId) => Effect.Effect<AssignmentRecord | undefined>
  /** People a role reaches, directly or through a team. */
  readonly holders: (roleIds: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<UserId>>
  readonly teamMembers: (teamId: TeamId) => Effect.Effect<ReadonlyArray<UserId>>
  /** Adds or updates a component's permissions and deletes those it no longer declares. */
  readonly syncComponentPermissions: (
    componentId: string,
    permissions: ReadonlyArray<{
      readonly definition: PermissionDefinition
      readonly title: LocalizedText
      readonly description: LocalizedText
    }>,
  ) => Effect.Effect<{ readonly removed: ReadonlyArray<Permission> }>
  /**
   * People holding any of a component's permissions, by their built-in role's defaults or through
   * a role: whose rights change when it starts or stops counting.
   */
  readonly componentHolders: (componentId: string) => Effect.Effect<ReadonlyArray<UserId>>
  /** People holding any of `permissions` through a role. */
  readonly permissionHolders: (
    permissions: ReadonlyArray<Permission>,
  ) => Effect.Effect<ReadonlyArray<UserId>>
}

export class RoleStore extends Context.Service<RoleStore, RoleStoreShape>()(
  "@audit/application/RoleStore",
) {}
