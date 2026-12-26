/**
 * What each person may do. Resource actions are named `<entity>.<verb>`; the verb decides the minimum
 * role on the resource. A component's types carry their component (`mail:thread.read`), so an
 * action splits at its last dot.
 *
 * Workspace rights are permissions: core's capabilities and a component's `<component>:<name>`. A
 * person holds the defaults of their built-in workspace role plus those of the roles assigned to
 * them or their teams, workspace-wide or on one project. Roles only add rights.
 */
import { Schema } from "effect"
import { COMPONENT_ENTITY_TYPE } from "./entity.ts"
import type { ResourceRole, WorkspaceRole } from "./roles.ts"

const verbRoles = {
  read: "viewer",
  comment: "commenter",
  react: "commenter",
  reply: "commenter",
  post: "commenter",
  create: "editor",
  update: "editor",
  move: "editor",
  delete_own: "editor",
  delete: "manager",
  archive: "manager",
  settings: "manager",
  manage_access: "manager",
} as const satisfies Record<string, ResourceRole>

export type ResourceVerb = keyof typeof verbRoles
export type ResourceAction = `${string}.${ResourceVerb}`

/**
 * Whether `value` names a resource action, such as `doc.read` or `mail:thread.read`, from outside
 * the type system.
 */
export const isResourceAction = (value: string): value is ResourceAction => {
  const dot = value.lastIndexOf(".")
  const subject = value.slice(0, dot)
  return (
    dot > 0 &&
    (/^[a-z_]+$/.test(subject) || COMPONENT_ENTITY_TYPE.test(subject)) &&
    Object.hasOwn(verbRoles, value.slice(dot + 1))
  )
}

/** `task.update` → `editor`; `mail:thread.read` → `viewer`. */
export const minimumRole = (action: ResourceAction): ResourceRole => {
  const verb = action.slice(action.lastIndexOf(".") + 1) as ResourceVerb
  return verbRoles[verb]
}

/**
 * Core's workspace capabilities and the built-in roles that hold each by default. This is the
 * table every workspace had before roles existed; the `permissions` rows seeded by the migration
 * copy it, so an upgraded workspace behaves exactly as before.
 */
const coreDefaults = {
  "workspace.settings": ["owner", "admin"],
  "members.manage": ["owner", "admin"],
  /** Members may invite only when the workspace setting allows it, and only as member or guest. */
  "invites.create": ["owner", "admin", "member"],
  "invites.manage": ["owner", "admin"],
  "teams.manage": ["owner", "admin"],
  "ai.configure": ["owner", "admin"],
  "trail.read": ["owner", "admin"],
  "projects.create": ["owner", "admin", "member"],
  "channels.create_public": ["owner", "admin", "member"],
  "private.read": ["owner", "admin"],
  "access.override": ["owner", "admin"],
  /** Creates, edits and deletes custom roles and assigns roles to people and teams. */
  "roles.manage": ["owner", "admin"],
  "workspace.transfer": ["owner"],
  "workspace.delete": ["owner"],
  "members.delete": ["owner"],
  /** Installs, updates, enables and removes components, which run with the server's full rights. */
  "components.manage": ["owner"],
} as const satisfies Record<string, ReadonlyArray<WorkspaceRole>>

export type WorkspaceCapability = keyof typeof coreDefaults

export const WORKSPACE_CAPABILITIES = Object.keys(
  coreDefaults,
) as ReadonlyArray<WorkspaceCapability>

export const isWorkspaceCapability = (value: string): value is WorkspaceCapability =>
  Object.hasOwn(coreDefaults, value)

/** Whether the built-in role holds a core capability by default. */
export const hasCapability = (role: WorkspaceRole, capability: WorkspaceCapability): boolean =>
  (coreDefaults[capability] as ReadonlyArray<WorkspaceRole>).includes(role)

/** The only workspace capabilities the AI may use on a user's behalf; admin actions never. */
export const aiCapabilities: Partial<Record<WorkspaceCapability, true>> = {
  "projects.create": true,
  "channels.create_public": true,
}

/**
 * A component's permission: `<component id>:<name>`, the name lowercase letters, digits and `_`,
 * optionally in two parts (`mail:accounts.manage`).
 */
export const COMPONENT_PERMISSION =
  /^[a-z][a-z0-9-]{0,39}:[a-z][a-z0-9_]{0,39}(?:\.[a-z][a-z0-9_]{0,39})?$/

export type ComponentPermission = `${string}:${string}`
export type Permission = WorkspaceCapability | ComponentPermission

export const Permission = Schema.Union([
  Schema.Literals(WORKSPACE_CAPABILITIES),
  Schema.TemplateLiteral([Schema.String, ":", Schema.String]).check(
    Schema.isPattern(COMPONENT_PERMISSION),
  ),
])

export const isPermissionName = (value: string): value is Permission =>
  isWorkspaceCapability(value) || COMPONENT_PERMISSION.test(value)

/** The component a permission belongs to, `null` for core's. */
export const permissionComponent = (permission: string): string | null => {
  const colon = permission.indexOf(":")
  return colon < 0 ? null : permission.slice(0, colon)
}

/**
 * Where a permission applies: `workspace` permissions only workspace-wide, `project` ones also
 * through a role assigned on one project.
 */
export const PermissionScope = Schema.Literals(["workspace", "project"])
export type PermissionScope = typeof PermissionScope.Type

/**
 * Rights no role may contain: only the built-in roles hold them. Anyone holding one can take over
 * the workspace (members, private data, settings, roles themselves, server code, sign-in), so a
 * custom or component role that carries one is refused.
 */
export const NEVER_GRANTABLE: Partial<Record<string, true>> = {
  "members.manage": true,
  "members.delete": true,
  "private.read": true,
  "access.override": true,
  "roles.manage": true,
  "components.manage": true,
  "ai.configure": true,
}

/** `NEVER_GRANTABLE`, plus every `workspace.*` and `auth.*` capability, now or added later. */
export const neverGrantable = (permission: string): boolean =>
  NEVER_GRANTABLE[permission] === true ||
  permission.startsWith("workspace.") ||
  permission === "auth" ||
  permission.startsWith("auth.")

export interface PermissionDefinition {
  readonly id: Permission
  /** `null` for core's. */
  readonly componentId: string | null
  readonly scope: PermissionScope
  /** Whether a custom or component role may contain it. */
  readonly grantable: boolean
  /** The built-in roles that hold it without any assignment. The owner always does. */
  readonly defaultRoles: ReadonlyArray<WorkspaceRole>
}

/** Core's capabilities as permissions: all workspace-wide. */
export const CORE_PERMISSIONS: ReadonlyArray<PermissionDefinition> = WORKSPACE_CAPABILITIES.map(
  (id) => ({
    id,
    componentId: null,
    scope: "workspace",
    grantable: !neverGrantable(id),
    defaultRoles: coreDefaults[id],
  }),
)

/** A component's permission as it declares it; the registry names it `<component id>:<name>`. */
export interface PermissionDeclaration {
  readonly name: string
  readonly scope: PermissionScope
  readonly grantable: boolean
  /** Owner is always added. */
  readonly defaultRoles: ReadonlyArray<WorkspaceRole>
}

/** The registry row for a component's declaration, or why it is refused. */
export const componentPermission = (
  componentId: string,
  declaration: PermissionDeclaration,
): PermissionDefinition | string => {
  const id = `${componentId}:${declaration.name}`
  if (!COMPONENT_PERMISSION.test(id)) {
    return `${declaration.name} must be lowercase letters, digits and _, starting with a letter`
  }
  const defaultRoles: ReadonlyArray<WorkspaceRole> = [
    "owner",
    ...(["admin", "member", "guest"] as const).filter((role) =>
      declaration.defaultRoles.includes(role),
    ),
  ]
  return {
    id: id as ComponentPermission,
    componentId,
    scope: declaration.scope,
    grantable: declaration.grantable,
    defaultRoles,
  }
}

/** Why a role may not hold `permissions`, or `null`. */
export const rolePermissionsProblem = (
  role: { readonly kind: "component" | "custom"; readonly componentId: string | null },
  permissions: ReadonlyArray<string>,
  registry: ReadonlyMap<string, PermissionDefinition>,
): string | null => {
  if (permissions.length === 0) return "A role holds at least one permission"
  for (const permission of permissions) {
    const definition = registry.get(permission)
    if (definition === undefined) return `Unknown permission ${permission}`
    // Checked on the name as well as the flag, so a registry row can never override the list.
    if (!definition.grantable || neverGrantable(permission)) {
      return `${permission} is held only through the built-in roles`
    }
    if (role.kind === "component" && definition.componentId !== role.componentId) {
      return `A component's role holds only that component's permissions, not ${permission}`
    }
  }
  return null
}

/** Why a role holding `permissions` may not be assigned on a project, or `null`. */
export const projectAssignmentProblem = (
  permissions: ReadonlyArray<string>,
  registry: ReadonlyMap<string, PermissionDefinition>,
): string | null => {
  const workspaceWide = permissions.find(
    (permission) => registry.get(permission)?.scope !== "project",
  )
  return workspaceWide === undefined
    ? null
    : `${workspaceWide} applies to the whole workspace, so this role cannot be given on one project`
}

/**
 * One way a person may hold a permission, as the resolver reads it: the default of their built-in
 * role (`assignment: null`) or a role assigned to them or one of their teams.
 */
export interface Grant {
  readonly permission: Permission
  readonly scope: PermissionScope
  /** `false` while its component is installed but not enabled. */
  readonly active: boolean
  /** The project an assignment is limited to; `null` workspace-wide. */
  readonly projectId: string | null
  readonly assignment: {
    readonly id: string
    readonly roleId: string
    /** The team it reaches the person through; `null` when assigned to them. */
    readonly teamId: string | null
  } | null
}

/** Why a grant gives nothing. */
export type IgnoredReason =
  /** Its component is installed but not enabled. */
  | "inactive"
  /** A guest never holds workspace-wide rights through a role, however it reached them. */
  | "guest"
  /** A workspace permission never applies through a role on one project. */
  | "project_scope"

export const ignoredReason = (role: WorkspaceRole, grant: Grant): IgnoredReason | null => {
  if (!grant.active) return "inactive"
  if (grant.assignment === null) return null
  if (grant.projectId === null) return role === "guest" ? "guest" : null
  return grant.scope === "project" ? null : "project_scope"
}

/** What a person may do: their workspace-wide permissions and those on single projects. */
export interface Rights {
  readonly role: WorkspaceRole
  readonly workspace: ReadonlySet<Permission>
  readonly projects: ReadonlyMap<string, ReadonlySet<Permission>>
}

export const resolveRights = (role: WorkspaceRole, grants: Iterable<Grant>): Rights => {
  const workspace = new Set<Permission>()
  const projects = new Map<string, Set<Permission>>()
  for (const grant of grants) {
    if (ignoredReason(role, grant) !== null) continue
    if (grant.projectId === null) {
      workspace.add(grant.permission)
      continue
    }
    let set = projects.get(grant.projectId)
    if (set === undefined) projects.set(grant.projectId, (set = new Set()))
    set.add(grant.permission)
  }
  return { role, workspace, projects }
}

/** Whether `rights` include `permission`, workspace-wide or, given a project, on that project. */
export const holds = (
  rights: Rights,
  permission: Permission,
  projectId: string | null = null,
): boolean =>
  rights.workspace.has(permission) ||
  (projectId !== null && rights.projects.get(projectId)?.has(permission) === true)

/** A permission somewhere: workspace-wide (`projectId: null`) or on one project. */
export interface PermissionAt {
  readonly permission: Permission
  readonly projectId: string | null
}

/** What of `needed` `rights` lack. */
export const missing = (
  rights: Rights,
  needed: Iterable<PermissionAt>,
): ReadonlyArray<PermissionAt> =>
  [...needed].filter(({ permission, projectId }) => !holds(rights, permission, projectId))

/** Every permission `rights` hold, where they hold it. */
export const heldPermissions = (rights: Rights): ReadonlyArray<PermissionAt> => [
  ...[...rights.workspace].map((permission) => ({ permission, projectId: null })),
  ...[...rights.projects].flatMap(([projectId, set]) =>
    [...set].map((permission) => ({ permission, projectId })),
  ),
]

/**
 * Whether someone counts as an admin for the workspace's "admins" two-factor policy: the owner and
 * admins, and anyone a role gives a core capability members do not hold by default.
 */
export const isPrivileged = (rights: Rights): boolean =>
  rights.role === "owner" ||
  rights.role === "admin" ||
  [...rights.workspace].some(
    (permission) => isWorkspaceCapability(permission) && !hasCapability("member", permission),
  )
