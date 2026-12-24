import { t } from "@lingui/core/macro"
import {
  Archive,
  Bell,
  Building,
  Calendar,
  CircleCheck,
  EyeOff,
  FileText,
  FolderKanban,
  HardDrive,
  Hash,
  House,
  Inbox,
  KeyRound,
  LayoutDashboard,
  List,
  Lock,
  type LucideIcon,
  Mail,
  MessagesSquare,
  Palette,
  PenLine,
  Puzzle,
  ScrollText,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  SquareKanban,
  User,
  UserPlus,
  Users,
  UsersRound,
  Waypoints,
  Wrench,
} from "lucide-react"
import { createElement, useSyncExternalStore } from "react"

/**
 * The navigation registry: every destination of the app, defined once. The sidebar views, the
 * phone tab bar, the phone drawer (the same sidebar views), the command palette, the `g` shortcuts
 * and the shortcuts help all render from it. Installed components add their pages at runtime with
 * `registerNavigationEntry`.
 */

/** Icons an entry may name. Installed components pick from these; unknown names show `puzzle`. */
export const NAV_ICONS = {
  archive: Archive,
  bell: Bell,
  building: Building,
  calendar: Calendar,
  "circle-check": CircleCheck,
  "eye-off": EyeOff,
  "file-text": FileText,
  "folder-kanban": FolderKanban,
  "hard-drive": HardDrive,
  hash: Hash,
  house: House,
  inbox: Inbox,
  "key-round": KeyRound,
  "layout-dashboard": LayoutDashboard,
  list: List,
  lock: Lock,
  mail: Mail,
  "messages-square": MessagesSquare,
  palette: Palette,
  "pen-line": PenLine,
  puzzle: Puzzle,
  "scroll-text": ScrollText,
  settings: Settings,
  shield: Shield,
  "shield-check": ShieldCheck,
  sparkles: Sparkles,
  "square-kanban": SquareKanban,
  user: User,
  "user-plus": UserPlus,
  users: Users,
  "users-round": UsersRound,
  waypoints: Waypoints,
  wrench: Wrench,
} as const satisfies Record<string, LucideIcon>

export type NavIconName = keyof typeof NAV_ICONS

/** The icon for `name`; names outside `NAV_ICONS` get the generic component icon. */
export const navIcon = (name: string): LucideIcon =>
  Object.hasOwn(NAV_ICONS, name) ? NAV_ICONS[name as NavIconName] : Puzzle

/** Renders the icon named by an entry, hidden from screen readers (the label names the row). */
export function NavIcon({
  name,
  className,
}: {
  readonly name: string
  readonly className?: string
}) {
  return createElement(navIcon(name), { "aria-hidden": true, className })
}

/** The sidebar view a destination belongs to. */
export type NavView = "workspace" | "project" | "admin" | "settings"

/** A titled section of a view. */
export type NavGroup =
  | "primary"
  | "workspace"
  | "knowledge"
  | "components"
  | "footer"
  | "project"
  | "admin-general"
  | "admin-people"
  | "admin-projects"
  | "admin-security"
  | "admin-infrastructure"
  | "admin-components"
  | "account"
  | "account-components"

/** Where an entry is listed. The phone drawer shows the sidebar views, so `sidebar` covers it. */
export type NavPlace = "sidebar" | "phone-tab" | "palette"

/** Live counts an entry can show. */
export type NavBadge = "inbox" | "chat"

/**
 * Role an entry needs: `admin` is a workspace owner or admin, `manager` a manager of the current
 * project. Entries without one are for everyone.
 */
export type NavRole = "admin" | "manager"

export interface NavEntry {
  readonly id: string
  readonly group: NavGroup
  /** Translated when called, so a locale switch relabels without re-registering. */
  readonly label: () => string
  /**
   * A shorter label for the phone tab bar, where five tabs share 375 px, when `label` does not
   * fit there in every language ("Caixa de entrada", "Bandeja de entrada").
   */
  readonly tabLabel?: () => string
  readonly icon: NavIconName | (string & {})
  /** Absolute app path. In project entries `$key` stands for the project key. */
  readonly path: string
  readonly role?: NavRole
  readonly badge?: NavBadge
  /** Extra words the palette matches on. */
  readonly keywords?: ReadonlyArray<string>
  readonly places: ReadonlyArray<NavPlace>
  /** `g` then this letter opens the entry. */
  readonly goKey?: string
  /** Active only on the exact path, not below it (overview pages). */
  readonly exact?: boolean
  /** A count an installed component keeps, shown like `badge`. */
  readonly liveBadge?: LiveBadge
}

/** A count kept outside React, such as an installed component's unread mail. */
export interface LiveBadge {
  readonly subscribe: (listener: () => void) => () => void
  readonly count: () => number
  /** What the count means, for screen readers: "3 unread". */
  readonly label: (count: number) => string
}

const noBadge = () => () => {}
const zero = () => 0

/** The current count of a live badge; 0 without one. */
export const useLiveBadge = (badge: LiveBadge | undefined): number =>
  useSyncExternalStore(badge?.subscribe ?? noBadge, badge?.count ?? zero, badge?.count ?? zero)

const everywhere: ReadonlyArray<NavPlace> = ["sidebar", "palette"]
const withTab: ReadonlyArray<NavPlace> = ["sidebar", "phone-tab", "palette"]

/** The built-in destinations, in display order. */
export const BUILT_IN_ENTRIES: ReadonlyArray<NavEntry> = [
  {
    id: "home",
    group: "primary",
    label: () => t`Home`,
    icon: "house",
    path: "/",
    places: withTab,
    goKey: "h",
    exact: true,
  },
  {
    id: "inbox",
    group: "primary",
    label: () => t`Inbox`,
    tabLabel: () => t({ message: "Inbox", context: "phone tab, one short word" }),
    icon: "inbox",
    path: "/inbox",
    badge: "inbox",
    keywords: ["notifications"],
    places: withTab,
    goKey: "i",
  },
  {
    id: "my-tasks",
    group: "primary",
    label: () => t`My tasks`,
    icon: "circle-check",
    path: "/my-tasks",
    keywords: ["assigned"],
    places: everywhere,
    goKey: "t",
  },
  {
    id: "chat",
    group: "workspace",
    label: () => t`Chat`,
    icon: "messages-square",
    path: "/chat",
    badge: "chat",
    keywords: ["channels", "messages"],
    places: withTab,
    goKey: "c",
  },
  {
    id: "docs",
    group: "workspace",
    label: () => t`Docs`,
    icon: "file-text",
    path: "/docs",
    keywords: ["documents", "wiki"],
    places: everywhere,
    goKey: "d",
  },
  {
    id: "calendar",
    group: "workspace",
    label: () => t`Calendar`,
    icon: "calendar",
    path: "/calendar",
    keywords: ["events"],
    places: everywhere,
  },
  {
    id: "projects",
    group: "workspace",
    label: () => t`Projects`,
    icon: "folder-kanban",
    path: "/projects",
    places: withTab,
    goKey: "p",
  },
  {
    id: "tags",
    group: "knowledge",
    label: () => t`Tags`,
    icon: "hash",
    path: "/tags",
    places: everywhere,
  },
  {
    id: "graph",
    group: "knowledge",
    label: () => t`Graph`,
    icon: "waypoints",
    path: "/graph",
    keywords: ["links"],
    places: everywhere,
  },
  {
    id: "admin",
    group: "footer",
    label: () => t`Admin`,
    icon: "shield",
    path: "/admin",
    role: "admin",
    places: ["sidebar"],
  },
  {
    id: "project-board",
    group: "project",
    label: () => t`Board`,
    icon: "square-kanban",
    path: "/p/$key/board",
    places: everywhere,
  },
  {
    id: "project-list",
    group: "project",
    label: () => t`List`,
    icon: "list",
    path: "/p/$key/list",
    places: everywhere,
  },
  {
    id: "project-calendar",
    group: "project",
    label: () => t`Calendar`,
    icon: "calendar",
    path: "/p/$key/calendar",
    places: everywhere,
  },
  {
    id: "project-docs",
    group: "project",
    label: () => t`Docs`,
    icon: "file-text",
    path: "/p/$key/docs",
    places: everywhere,
  },
  {
    id: "project-graph",
    group: "project",
    label: () => t`Graph`,
    icon: "waypoints",
    path: "/p/$key/graph",
    places: everywhere,
  },
  {
    id: "project-settings",
    group: "project",
    label: () => t`Settings`,
    icon: "settings",
    path: "/p/$key/settings",
    role: "manager",
    places: everywhere,
  },
  {
    id: "admin-overview",
    group: "admin-general",
    label: () => t`Overview`,
    icon: "layout-dashboard",
    path: "/admin",
    role: "admin",
    places: everywhere,
    exact: true,
  },
  {
    id: "admin-workspace",
    group: "admin-general",
    label: () => t`Workspace`,
    icon: "building",
    path: "/admin/workspace",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-branding",
    group: "admin-general",
    label: () => t`Branding`,
    icon: "palette",
    path: "/admin/branding",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-members",
    group: "admin-people",
    label: () => t`Members`,
    icon: "users",
    path: "/admin/members",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-invites",
    group: "admin-people",
    label: () => t`Invites`,
    icon: "user-plus",
    path: "/admin/invites",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-teams",
    group: "admin-people",
    label: () => t`Teams`,
    icon: "users-round",
    path: "/admin/teams",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-access",
    group: "admin-people",
    label: () => t`Access review`,
    icon: "shield-check",
    path: "/admin/access",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-projects",
    group: "admin-projects",
    label: () => t`Projects`,
    icon: "folder-kanban",
    path: "/admin/projects",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-security",
    group: "admin-security",
    label: () => t`Security`,
    icon: "lock",
    path: "/admin/security",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-audit",
    group: "admin-security",
    label: () => t`Audit log`,
    icon: "scroll-text",
    path: "/admin/audit",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-retention",
    group: "admin-security",
    label: () => t`Retention`,
    icon: "archive",
    path: "/admin/retention",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-email",
    group: "admin-infrastructure",
    label: () => t`Email`,
    icon: "mail",
    path: "/admin/email",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-storage",
    group: "admin-infrastructure",
    label: () => t`Storage`,
    icon: "hard-drive",
    path: "/admin/storage",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-maintenance",
    group: "admin-infrastructure",
    label: () => t`Maintenance`,
    icon: "wrench",
    path: "/admin/maintenance",
    role: "admin",
    places: everywhere,
  },
  {
    id: "admin-ai",
    group: "admin-infrastructure",
    label: () => t`AI`,
    icon: "sparkles",
    path: "/admin/ai",
    role: "admin",
    keywords: ["assistant"],
    places: everywhere,
  },
  {
    id: "admin-components",
    group: "admin-components",
    label: () => t`Components`,
    icon: "puzzle",
    path: "/admin/components",
    role: "admin",
    keywords: ["plugins", "extensions"],
    places: everywhere,
  },
  {
    id: "settings-profile",
    group: "account",
    label: () => t`Profile`,
    icon: "user",
    path: "/settings/profile",
    places: everywhere,
  },
  {
    id: "settings-notifications",
    group: "account",
    label: () => t`Notifications`,
    icon: "bell",
    path: "/settings/notifications",
    places: everywhere,
  },
  {
    id: "settings-editor",
    group: "account",
    label: () => t`Editor`,
    icon: "pen-line",
    path: "/settings/editor",
    places: everywhere,
  },
  {
    id: "settings-assistant",
    group: "account",
    label: () => t`Assistant`,
    icon: "sparkles",
    path: "/settings/assistant",
    keywords: ["ai"],
    places: everywhere,
  },
  {
    id: "settings-security",
    group: "account",
    label: () => t`Security`,
    icon: "key-round",
    path: "/settings/security",
    keywords: ["password", "two-factor"],
    places: everywhere,
  },
  {
    id: "settings-privacy",
    group: "account",
    label: () => t`Privacy`,
    icon: "eye-off",
    path: "/settings/privacy",
    keywords: ["export"],
    places: everywhere,
  },
]

/** The groups of each view, in display order. */
export const VIEW_GROUPS: Readonly<Record<NavView, ReadonlyArray<NavGroup>>> = {
  workspace: ["primary", "workspace", "knowledge", "components", "footer"],
  project: ["project"],
  admin: [
    "admin-general",
    "admin-people",
    "admin-projects",
    "admin-security",
    "admin-infrastructure",
    "admin-components",
  ],
  settings: ["account", "account-components"],
}

/** The view a group belongs to. */
export const viewOfGroup = (group: NavGroup): NavView => {
  if (group === "project") return "project"
  if (group === "account" || group === "account-components") return "settings"
  if (group.startsWith("admin-")) return "admin"
  return "workspace"
}

/** Translated title of a group. `primary` and `footer` have none. */
export const navGroupLabel = (group: NavGroup): string | undefined => {
  switch (group) {
    case "primary":
    case "footer":
      return undefined
    case "workspace":
      return t`Workspace`
    case "knowledge":
      return t`Knowledge`
    case "components":
    case "admin-components":
    case "account-components":
      return t`Components`
    case "project":
      return t`Project`
    case "admin-general":
      return t`General`
    case "admin-people":
      return t`People`
    case "admin-projects":
      return t`Projects`
    case "admin-security":
      return t`Security and compliance`
    case "admin-infrastructure":
      return t`Infrastructure`
    case "account":
      return t`Account`
  }
}

/** The sidebar view for a path: project pages, the admin console, settings, or the workspace. */
export const sidebarViewFor = (pathname: string): NavView => {
  if (/^\/p\/[^/]+/.test(pathname)) return "project"
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return "admin"
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings"
  return "workspace"
}

/** Project key from a `/p/<key>/…` path. */
export const projectKeyFromPath = (pathname: string): string | undefined =>
  /^\/p\/([^/]+)/.exec(pathname)?.[1]

/** The entry's path with `$key` filled in. */
export const entryPath = (entry: NavEntry, projectKey: string | undefined): string =>
  entry.path.replace("$key", projectKey ?? "")

/** Whether `pathname` is the entry's page, or below it unless the entry is `exact`. */
export const isEntryActive = (
  entry: NavEntry,
  pathname: string,
  projectKey: string | undefined,
): boolean => {
  const path = entryPath(entry, projectKey)
  if (entry.exact === true || path === "/") return pathname === path
  return pathname === path || pathname.startsWith(`${path}/`)
}

/** What the viewer may see: workspace admin, and manager of the current project. */
export interface NavAccess {
  readonly admin: boolean
  readonly manager: boolean
}

/** Entries of `place` the viewer may see, optionally only those of one view. */
export const navEntriesFor = (
  entries: ReadonlyArray<NavEntry>,
  place: NavPlace,
  access: NavAccess,
  view?: NavView,
): ReadonlyArray<NavEntry> =>
  entries.filter(
    (entry) =>
      entry.places.includes(place) &&
      (entry.role === undefined || access[entry.role]) &&
      (view === undefined || viewOfGroup(entry.group) === view),
  )

/** A page an installed component adds to the navigation. */
export interface ComponentNavEntry {
  /** Unique within the component set; registering the same id again replaces the entry. */
  readonly id: string
  /** Shown as given: the component supplies it in the viewer's language. */
  readonly label: string
  /** A name from `NAV_ICONS`; anything else shows the generic component icon. */
  readonly icon: string
  /** Absolute app path, e.g. `/x/mail`. */
  readonly path: string
  /**
   * Where it is listed: the workspace's Components group (default), the settings view (a
   * personal settings panel) or the admin console (a workspace settings panel, admins only).
   */
  readonly view?: "workspace" | "settings" | "admin"
  readonly badge?: LiveBadge
}

const COMPONENT_GROUPS = {
  workspace: "components",
  settings: "account-components",
  admin: "admin-components",
} as const satisfies Record<NonNullable<ComponentNavEntry["view"]>, NavGroup>

let runtimeEntries: ReadonlyArray<NavEntry> = []
let allEntries: ReadonlyArray<NavEntry> = BUILT_IN_ENTRIES
const listeners = new Set<() => void>()

const publish = (next: ReadonlyArray<NavEntry>) => {
  runtimeEntries = next
  allEntries = [...BUILT_IN_ENTRIES, ...runtimeEntries]
  for (const listener of listeners) listener()
}

/**
 * Adds an installed component's page to a Components group of the sidebar and the command palette.
 * Returns a function that removes it again. Paths must stay inside the app.
 */
export function registerNavigationEntry(entry: ComponentNavEntry): () => void {
  if (!entry.path.startsWith("/") || entry.path.startsWith("//")) {
    throw new Error(`Navigation entry "${entry.id}" needs an app path starting with "/".`)
  }
  const id = `component:${entry.id}`
  const view = entry.view ?? "workspace"
  const navEntry: NavEntry = {
    id,
    group: COMPONENT_GROUPS[view],
    label: () => entry.label,
    icon: entry.icon,
    path: entry.path,
    places: ["sidebar", "palette"],
    ...(view === "admin" ? { role: "admin" as const } : {}),
    ...(entry.badge === undefined ? {} : { liveBadge: entry.badge }),
  }
  publish([...runtimeEntries.filter((candidate) => candidate.id !== id), navEntry])
  return () => {
    if (runtimeEntries.includes(navEntry)) {
      publish(runtimeEntries.filter((candidate) => candidate !== navEntry))
    }
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Every entry, built-in and registered at runtime; re-renders when components register. */
export const useNavigationEntries = (): ReadonlyArray<NavEntry> =>
  useSyncExternalStore(
    subscribe,
    () => allEntries,
    () => allEntries,
  )
