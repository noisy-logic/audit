import { readSlug } from "@audit/domain/projects/refs"
import { t } from "@lingui/core/macro"
import type { QueryKey } from "@tanstack/query-core"
import { createStore, type Readable } from "./store.ts"

/**
 * The navigation registry: every destination of the app, defined once. The sidebar views, the
 * phone tab bar, the phone drawer (the same sidebar views), the command palette, the `g` shortcuts
 * and the shortcuts help all render from it. Features, installed components included, add theirs
 * with `registerWebFeature` (`navigation`).
 */

/** Icons an entry may name (lucide names); each interface draws them. Installed components pick
 * from these; unknown names show `puzzle`. */
export const NAV_ICON_NAMES = [
  "archive",
  "bell",
  "building",
  "calendar",
  "circle-check",
  "eye-off",
  "file-text",
  "folder-kanban",
  "git-pull-request",
  "hard-drive",
  "hash",
  "house",
  "inbox",
  "key-round",
  "layout-dashboard",
  "list",
  "lock",
  "mail",
  "messages-square",
  "palette",
  "pen-line",
  "puzzle",
  "scroll-text",
  "settings",
  "shield",
  "shield-check",
  "sparkles",
  "square-kanban",
  "user",
  "user-plus",
  "users",
  "users-round",
  "waypoints",
  "wrench",
] as const

export type NavIconName = (typeof NAV_ICON_NAMES)[number]

const ICON_NAMES: ReadonlySet<string> = new Set(NAV_ICON_NAMES)

/** The icon name to draw for `name`: itself when known, else the generic component icon. */
export const navIconName = (name: string): NavIconName =>
  ICON_NAMES.has(name) ? (name as NavIconName) : "puzzle"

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
  /** Absolute app path. In project entries `$slug` (the route's parameter) stands for the project's slug. */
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
  /** Other paths whose pages belong to the entry, and the pages below them (Chat's conversations). */
  readonly within?: ReadonlyArray<string>
  /** A count an installed component keeps, shown like `badge`. */
  readonly liveBadge?: LiveBadge
  /**
   * Whether the destination applies right now, asked only once the interface has a page for it:
   * a feature that is off or not set up is listed nowhere. Without it the entry always applies.
   */
  readonly available?: NavAvailability
}

/** A cached question whose answer says whether an entry is listed (`NavEntry.available`). */
export interface NavAvailability {
  readonly queryKey: QueryKey
  readonly queryFn: () => Promise<boolean>
}

/** A count kept outside the interface, such as an installed component's unread mail. */
export interface LiveBadge {
  readonly subscribe: (listener: () => void) => () => void
  readonly count: () => number
  /** What the count means, for screen readers: "3 unread". */
  readonly label: (count: number) => string
}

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
    within: ["/c", "/threads", "/saved"],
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
    id: "projects",
    group: "workspace",
    label: () => t`Projects`,
    icon: "folder-kanban",
    path: "/projects",
    // A project's pages are below Projects: its tab is the current one there.
    within: ["/p"],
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
    path: "/p/$slug/board",
    places: everywhere,
  },
  {
    id: "project-list",
    group: "project",
    label: () => t`List`,
    icon: "list",
    path: "/p/$slug/list",
    places: everywhere,
  },
  {
    id: "project-docs",
    group: "project",
    label: () => t`Docs`,
    icon: "file-text",
    path: "/p/$slug/docs",
    places: everywhere,
  },
  {
    id: "project-settings",
    group: "project",
    label: () => t`Settings`,
    icon: "settings",
    path: "/p/$slug/settings",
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
    id: "admin-roles",
    group: "admin-people",
    label: () => t`Roles`,
    icon: "key-round",
    path: "/admin/roles",
    role: "admin",
    keywords: ["permissions"],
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

/**
 * The project slug of a `/p/<slug>/…` path, in the form slugs are made (`/p/S%C3%A3o-Paulo` →
 * `sao-paulo`); `undefined` elsewhere.
 */
export const projectSlugFromPath = (pathname: string): string | undefined => {
  const typed = /^\/p\/([^/]+)/.exec(pathname)?.[1]
  if (typed === undefined) return undefined
  try {
    return readSlug(decodeURIComponent(typed)) ?? undefined
  } catch {
    // A malformed escape (`/p/%E0`) names no project.
    return undefined
  }
}

/** The entry's path with `$slug` filled in. */
export const entryPath = (entry: NavEntry, projectSlug: string | undefined): string =>
  entry.path.replace("$slug", projectSlug ?? "")

/** Whether `pathname` is the entry's page, or below it unless the entry is `exact`. */
export const isEntryActive = (
  entry: NavEntry,
  pathname: string,
  projectSlug: string | undefined,
): boolean => {
  const path = entryPath(entry, projectSlug)
  if (entry.exact === true || path === "/") return pathname === path
  return [path, ...(entry.within ?? [])].some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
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

/** A destination a feature adds (`registerWebFeature`), placed among the built-in ones. */
export interface FeatureNavEntry extends NavEntry {
  /**
   * Listed right after the entry with this id in its own group; at the end of its group without
   * one, or when the group has no such entry.
   */
  readonly after?: string
}

let featureEntries: ReadonlyArray<FeatureNavEntry> = []
const allEntries = createStore<ReadonlyArray<NavEntry>>(BUILT_IN_ENTRIES)
/**
 * Each feature entry as listed, made once: lists key their rows by entry, so an entry made again at
 * every `publish` would mount its row (and its badge, which reads its count) again whenever any
 * other feature comes or goes.
 */
const listed = new WeakMap<FeatureNavEntry, NavEntry>()

/** Every entry: built-in and of the features. */
export const navigationEntries: Readable<ReadonlyArray<NavEntry>> = allEntries

/**
 * The built-in entries with the features' placed among them. Placed in the order of their ids, not
 * of registration, so the rows keep their order whichever component loads first.
 */
const withFeatures = (): ReadonlyArray<NavEntry> => {
  const entries: Array<NavEntry> = [...BUILT_IN_ENTRIES]
  for (const entry of featureEntries.toSorted((a, b) => b.id.localeCompare(a.id))) {
    const { after } = entry
    let navEntry = listed.get(entry)
    if (navEntry === undefined) {
      const { after: _after, ...own } = entry
      navEntry = own
      listed.set(entry, own)
    }
    const anchor =
      after === undefined
        ? -1
        : entries.findIndex((other) => other.id === after && other.group === entry.group)
    const lastOfGroup = entries.findLastIndex((other) => other.group === entry.group)
    const at = anchor === -1 ? lastOfGroup : anchor
    entries.splice(at === -1 ? entries.length : at + 1, 0, navEntry)
  }
  return entries
}

const publish = () => {
  allEntries.set(withFeatures())
}

/**
 * Adds a feature's destinations, each after its anchor. Returns a function that removes them again.
 * `registerWebFeature` calls it.
 */
export const registerFeatureEntries = (entries: ReadonlyArray<FeatureNavEntry>): (() => void) => {
  featureEntries = [...featureEntries, ...entries]
  publish()
  return () => {
    if (!entries.some((entry) => featureEntries.includes(entry))) return
    featureEntries = featureEntries.filter((entry) => !entries.includes(entry))
    publish()
  }
}
