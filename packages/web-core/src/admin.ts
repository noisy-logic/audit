/**
 * Reads and rules of the settings pages, the admin console and the component store, without a
 * framework. The pages draw them; what may be changed, by whom, is decided here so every interface
 * agrees.
 */
import type { PermissionInfo, Role } from "@audit/domain/roles/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { ProjectId } from "@audit/domain/ids"
import type { TrailFilter } from "@audit/domain/trail/schema"
import { neverGrantable } from "@audit/domain/permissions"
import { queryOptions } from "./query.ts"
import { ApiError, callApi } from "./api.ts"

export const adminKeys = {
  security: ["auth", "security"] as const,
  sessions: ["auth", "sessions"] as const,
  identities: ["auth", "identities"] as const,
  providers: ["auth", "providers"] as const,
  roles: ["roles"] as const,
  permissions: ["permissions"] as const,
  assignments: ["role-assignments"] as const,
  trail: (filter: TrailFilter) => ["trail", filter] as const,
  maintenance: ["admin", "maintenance"] as const,
  reindex: ["search", "reindex"] as const,
  signups: ["admin", "signups"] as const,
  official: (locale: string) => ["admin", "components", "official", locale] as const,
  componentSettings: (scope: string, id: string, projectId?: string) =>
    ["component-settings", scope, id, projectId ?? ""] as const,
  delegations: ["delegations"] as const,
}

/** The signed-in person's sign-in: what the provider lets them change themselves. */
export const ownSecurityQuery = queryOptions({
  queryKey: adminKeys.security,
  queryFn: () => callApi((api) => api.authSession.security()),
})

export const sessionsQuery = queryOptions({
  queryKey: adminKeys.sessions,
  queryFn: () => callApi((api) => api.authSession.sessions()),
})

export const identitiesQuery = queryOptions({
  queryKey: adminKeys.identities,
  queryFn: () => callApi((api) => api.authSession.identities()),
})

export const delegationsQuery = queryOptions({
  queryKey: adminKeys.delegations,
  queryFn: () => callApi((api) => api.components.delegations()),
})

/** The owner's sign-in providers. */
export const providersQuery = queryOptions({
  queryKey: adminKeys.providers,
  queryFn: () => callApi((api) => api.authAdmin.overview()),
})

export const rolesQuery = queryOptions({
  queryKey: adminKeys.roles,
  queryFn: () => callApi((api) => api.roles.list()),
})

export const permissionsQuery = queryOptions({
  queryKey: adminKeys.permissions,
  queryFn: () => callApi((api) => api.roles.permissions()),
})

export const assignmentsQuery = queryOptions({
  queryKey: adminKeys.assignments,
  queryFn: () => callApi((api) => api.roles.assignments({ query: {} })),
})

export const trailQuery = (filter: TrailFilter) =>
  queryOptions({
    queryKey: adminKeys.trail(filter),
    queryFn: () => callApi((api) => api.trail.list({ query: filter })),
  })

export const maintenanceQuery = queryOptions({
  queryKey: adminKeys.maintenance,
  queryFn: () => callApi((api) => api.admin.maintenance()),
})

export const reindexStatusQuery = queryOptions({
  queryKey: adminKeys.reindex,
  queryFn: () => callApi((api) => api.search.reindexStatus()),
})

export const pendingSignupsQuery = queryOptions({
  queryKey: adminKeys.signups,
  queryFn: () => callApi((api) => api.admin.pendingSignups()),
})

/** The installed components and the packages the server came with; the owner only. */
export const adminComponentsQuery = queryOptions({
  queryKey: ["admin", "components"] as const,
  queryFn: () => callApi((api) => api.componentsAdmin.list()),
})

export const officialComponentsQuery = (locale: "en" | "es" | "pt-BR") =>
  queryOptions({
    queryKey: adminKeys.official(locale),
    queryFn: () => callApi((api) => api.componentsAdmin.official({ query: { locale } })),
  })

export type SettingsScope = "workspace" | "user" | "project"

/** A component's settings form of one scope (`project` needs the project). */
export const componentSettingsQuery = (scope: SettingsScope, id: string, projectId?: ProjectId) =>
  queryOptions({
    queryKey: adminKeys.componentSettings(scope, id, projectId),
    queryFn: () =>
      callApi((api) =>
        scope === "workspace"
          ? api.componentSettings.workspace({ params: { id } })
          : scope === "user"
            ? api.componentSettings.mine({ params: { id } })
            : api.componentSettings.project({ params: { id, projectId: projectId! } }),
      ),
  })

/** Saves a component's settings of one scope; secrets left empty keep their stored value. */
export const saveComponentSettings = (
  scope: SettingsScope,
  id: string,
  values: Readonly<Record<string, unknown>>,
  projectId?: ProjectId,
) =>
  callApi((api) =>
    scope === "workspace"
      ? api.componentSettings.updateWorkspace({ params: { id }, payload: { values } })
      : scope === "user"
        ? api.componentSettings.updateMine({ params: { id }, payload: { values } })
        : api.componentSettings.updateProject({
            params: { id, projectId: projectId! },
            payload: { values },
          }),
  )

/** Whether the signed-in person holds a workspace permission. */
export const holds = (me: Pick<Me, "permissions"> | undefined, permission: string): boolean =>
  me?.permissions.workspace.includes(permission as never) === true

/**
 * The permissions the person may put in a role: ones a role may hold at all, that are active, and
 * that the person holds themselves. Nobody grants what they do not hold.
 */
export const grantablePermissions = (
  catalog: ReadonlyArray<PermissionInfo>,
  held: ReadonlyArray<string>,
): ReadonlyArray<PermissionInfo> => {
  const own = new Set(held)
  return catalog.filter(
    (permission) =>
      permission.grantable &&
      permission.active &&
      !neverGrantable(permission.id) &&
      own.has(permission.id),
  )
}

/**
 * Whether the person may assign or edit `role`: a custom role, or a component's, all of whose
 * permissions they hold. Built-in roles change only through a member's role.
 */
export const mayManageRole = (role: Role, held: ReadonlyArray<string>): boolean => {
  if (role.kind === "builtin") return false
  const own = new Set(held)
  return [...role.permissions, ...(role.pendingPermissions ?? [])].every((permission) =>
    own.has(permission),
  )
}

/** A trail page's events as CSV, the columns the audit log shows. */
export const trailCsv = (
  events: ReadonlyArray<{
    readonly seq: number
    readonly at: Date
    readonly actorName: string | null
    readonly actorType: string
    readonly action: string
    readonly entityType: string | null
    readonly entityId: string | null
    readonly projectId: string | null
  }>,
): string => {
  const cell = (value: string | number | null) => {
    const text = value === null ? "" : String(value)
    // A leading = + - @ would run as a formula in a spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
    return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
  }
  const header = [
    "seq",
    "at",
    "actor",
    "actor_type",
    "action",
    "entity_type",
    "entity_id",
    "project_id",
  ]
  const lines = events.map((event) =>
    [
      event.seq,
      event.at.toISOString(),
      event.actorName,
      event.actorType,
      event.action,
      event.entityType,
      event.entityId,
      event.projectId,
    ]
      .map(cell)
      .join(","),
  )
  return [header.join(","), ...lines].join("\n")
}

/** Saves `blob` as a file named `name` through the browser's download. */
export const saveBlob = (blob: Blob, name: string): void => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

/** The file name a response's `Content-Disposition` gives, else `fallback`. */
const fileNameOf = (response: Response, fallback: string): string => {
  const header = response.headers.get("content-disposition") ?? ""
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1]
  if (encoded !== undefined) return decodeURIComponent(encoded)
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback
}

/**
 * Downloads what a POST answers (exports are POSTs, so a cross-site link cannot start one).
 * Rejects with the status when the server refuses.
 */
export const downloadPost = async (path: string, fallbackName: string): Promise<void> => {
  const response = await fetch(path, { method: "POST", credentials: "same-origin" })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  saveBlob(await response.blob(), fileNameOf(response, fallbackName))
}

/** Sends `file` as the multipart part `file` (with `fields`), answering the JSON reply. */
export const postFile = async <A>(
  path: string,
  file: File,
  fields: Readonly<Record<string, string>> = {},
  headers: Readonly<Record<string, string>> = {},
): Promise<A> => {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  form.append("file", file)
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers,
    body: form,
  })
  const text = await response.text()
  const body: unknown = text === "" ? null : JSON.parse(text)
  if (!response.ok) {
    const tag =
      typeof body === "object" && body !== null && "_tag" in body && typeof body._tag === "string"
        ? body._tag
        : `HTTP ${response.status}`
    throw new ApiError(tag, body)
  }
  return body as A
}
