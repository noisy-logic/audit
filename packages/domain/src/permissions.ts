/**
 * What each role may do. Resource actions are named `<entity>.<verb>`; the verb decides the minimum
 * role on the resource. A component's types carry their component (`mail:thread.read`), so an
 * action splits at its last dot. Workspace capabilities come from the workspace role alone.
 */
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

export const WorkspaceCapabilities = {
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
  "workspace.transfer": ["owner"],
  "workspace.delete": ["owner"],
  "members.delete": ["owner"],
  /** Installs, updates, enables and removes components, which run with the server's full rights. */
  "components.manage": ["owner"],
} as const satisfies Record<string, ReadonlyArray<WorkspaceRole>>

export type WorkspaceCapability = keyof typeof WorkspaceCapabilities

export const hasCapability = (role: WorkspaceRole, capability: WorkspaceCapability): boolean =>
  (WorkspaceCapabilities[capability] as ReadonlyArray<WorkspaceRole>).includes(role)

/** The only workspace capabilities the AI may use on a user's behalf; admin actions never. */
export const aiCapabilities: Partial<Record<WorkspaceCapability, true>> = {
  "projects.create": true,
  "channels.create_public": true,
}
