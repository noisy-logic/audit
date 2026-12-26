/**
 * Roles as sets of permissions, and where they apply. Built-in roles (the workspace roles) are
 * read-only; a component brings its own roles over its own permissions; an owner or admin makes
 * custom ones. A role is assigned to a person or a team, workspace-wide or on one project.
 */
import { Schema } from "effect"
import { ProjectId, TeamId, UserId, Uuid } from "../ids.ts"
import { Permission, PermissionScope } from "../permissions.ts"
import { WorkspaceRole } from "../roles.ts"

/**
 * Text in several languages; `en` is required and the fallback. A custom role's name and description,
 * typed in one language, sit under `en`.
 */
export const LocalizedText = Schema.StructWithRest(Schema.Struct({ en: Schema.String }), [
  Schema.Record(Schema.String, Schema.String),
])
export type LocalizedText = typeof LocalizedText.Type

/** A component's role: `<component id>:<name>`, the same shape as its permissions' names. */
export const COMPONENT_ROLE = /^[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9_]{0,39}$/

/** A built-in role's id is its workspace role; a component's `<component>:<name>`; a custom one a UUID. */
export const RoleId = Schema.Union([
  WorkspaceRole,
  Schema.TemplateLiteral([Schema.String, ":", Schema.String]).check(
    Schema.isPattern(COMPONENT_ROLE),
  ),
  Uuid,
])
export type RoleId = typeof RoleId.Type

export const RoleKind = Schema.Literals(["builtin", "component", "custom"])
export type RoleKind = typeof RoleKind.Type

export const RoleAssignmentId = Uuid.pipe(Schema.brand("RoleAssignmentId"))
export type RoleAssignmentId = typeof RoleAssignmentId.Type

export const PermissionInfo = Schema.Struct({
  id: Permission,
  componentId: Schema.NullOr(Schema.String),
  scope: PermissionScope,
  /** Whether a custom or component role may hold it; otherwise only built-in roles do. */
  grantable: Schema.Boolean,
  defaultRoles: Schema.Array(WorkspaceRole),
  /** `false` while its component is installed but not enabled: nobody holds it then. */
  active: Schema.Boolean,
  title: LocalizedText,
  description: LocalizedText,
})
export type PermissionInfo = typeof PermissionInfo.Type

export const Role = Schema.Struct({
  id: RoleId,
  kind: RoleKind,
  componentId: Schema.NullOr(Schema.String),
  name: LocalizedText,
  description: LocalizedText,
  permissions: Schema.Array(Permission),
  /**
   * A component update that would widen this role while it is assigned: the permissions it would
   * then hold, waiting for the owner's confirmation. `null` when nothing waits.
   */
  pendingPermissions: Schema.NullOr(Schema.Array(Permission)),
  /** How many assignments name it; built-in roles count their members. */
  assignmentCount: Schema.Int,
})
export type Role = typeof Role.Type

const RoleName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(80),
)
const RoleDescription = Schema.String.check(Schema.isMaxLength(500))
const RolePermissions = Schema.Array(Permission).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(200),
  Schema.isUnique(),
)

export const CreateRoleInput = Schema.Struct({
  name: RoleName,
  description: Schema.optionalKey(RoleDescription),
  permissions: RolePermissions,
})
export type CreateRoleInput = typeof CreateRoleInput.Type

/** What an edit of a custom role changes; what it leaves out stays. */
export const RoleChanges = Schema.Struct({
  name: Schema.optionalKey(RoleName),
  description: Schema.optionalKey(RoleDescription),
  permissions: Schema.optionalKey(RolePermissions),
})
export type RoleChanges = typeof RoleChanges.Type

export const UpdateRoleInput = Schema.Struct({ roleId: Uuid, ...RoleChanges.fields })
export type UpdateRoleInput = typeof UpdateRoleInput.Type

export const RoleAssignment = Schema.Struct({
  id: RoleAssignmentId,
  roleId: RoleId,
  /** Exactly one of `userId` and `teamId`. */
  userId: Schema.NullOr(UserId),
  teamId: Schema.NullOr(TeamId),
  /** `null`: workspace-wide. */
  projectId: Schema.NullOr(ProjectId),
  assignedBy: Schema.NullOr(UserId),
  createdAt: Schema.Date,
})
export type RoleAssignment = typeof RoleAssignment.Type

export const AssignRoleInput = Schema.Struct({
  /** Built-in roles are not assigned here: they are the member's workspace role. */
  roleId: Schema.Union([
    Schema.TemplateLiteral([Schema.String, ":", Schema.String]).check(
      Schema.isPattern(COMPONENT_ROLE),
    ),
    Uuid,
  ]),
  userId: Schema.optionalKey(UserId),
  teamId: Schema.optionalKey(TeamId),
  projectId: Schema.optionalKey(ProjectId),
})
export type AssignRoleInput = typeof AssignRoleInput.Type

export const RoleAssignmentsQuery = Schema.Struct({
  roleId: Schema.optionalKey(RoleId),
  userId: Schema.optionalKey(UserId),
  teamId: Schema.optionalKey(TeamId),
})
export type RoleAssignmentsQuery = typeof RoleAssignmentsQuery.Type

/** Where a person's permission comes from. */
export const PermissionSource = Schema.Union([
  /** The defaults of their built-in role. */
  Schema.TaggedStruct("BuiltIn", { role: WorkspaceRole }),
  Schema.TaggedStruct("Assigned", {
    assignmentId: RoleAssignmentId,
    roleId: RoleId,
    /** The team it reaches them through; `null` when assigned to them. */
    teamId: Schema.NullOr(TeamId),
  }),
])
export type PermissionSource = typeof PermissionSource.Type

export const EffectivePermission = Schema.Struct({
  permission: Permission,
  projectId: Schema.NullOr(ProjectId),
  sources: Schema.Array(PermissionSource),
})
export type EffectivePermission = typeof EffectivePermission.Type

/** An assignment that reaches the person but gives them nothing, and why. */
export const IgnoredGrant = Schema.Struct({
  assignmentId: Schema.NullOr(RoleAssignmentId),
  roleId: RoleId,
  permission: Permission,
  projectId: Schema.NullOr(ProjectId),
  reason: Schema.Literals(["inactive", "guest", "project_scope"]),
})
export type IgnoredGrant = typeof IgnoredGrant.Type

/** What a person may do and why, for an admin screen that explains itself. */
export const EffectivePermissions = Schema.Struct({
  userId: UserId,
  role: WorkspaceRole,
  permissions: Schema.Array(EffectivePermission),
  ignored: Schema.Array(IgnoredGrant),
})
export type EffectivePermissions = typeof EffectivePermissions.Type

/** The signed-in person's own permissions, as the session gives them to the client. */
export const OwnPermissions = Schema.Struct({
  workspace: Schema.Array(Permission),
  projects: Schema.Array(
    Schema.Struct({ projectId: ProjectId, permissions: Schema.Array(Permission) }),
  ),
})
export type OwnPermissions = typeof OwnPermissions.Type
