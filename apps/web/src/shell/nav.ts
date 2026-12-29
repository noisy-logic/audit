import type { Icon } from "@audit/kit/button"
import type { EntityType } from "@audit/domain/entity"
import { navIconName, type NavIconName } from "@audit/web-core/navigation"
import type { AnyRoute, AnyRouter } from "@tanstack/solid-router"
import Archive from "lucide-solid/icons/archive"
import Bell from "lucide-solid/icons/bell"
import Building from "lucide-solid/icons/building"
import Calendar from "lucide-solid/icons/calendar"
import CircleCheck from "lucide-solid/icons/circle-check"
import EyeOff from "lucide-solid/icons/eye-off"
import FileText from "lucide-solid/icons/file-text"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import GitPullRequest from "lucide-solid/icons/git-pull-request"
import HardDrive from "lucide-solid/icons/hard-drive"
import Hash from "lucide-solid/icons/hash"
import House from "lucide-solid/icons/house"
import Inbox from "lucide-solid/icons/inbox"
import KeyRound from "lucide-solid/icons/key-round"
import LayoutDashboard from "lucide-solid/icons/layout-dashboard"
import List from "lucide-solid/icons/list"
import Lock from "lucide-solid/icons/lock"
import Mail from "lucide-solid/icons/mail"
import MessagesSquare from "lucide-solid/icons/messages-square"
import Palette from "lucide-solid/icons/palette"
import PenLine from "lucide-solid/icons/pen-line"
import Puzzle from "lucide-solid/icons/puzzle"
import ScrollText from "lucide-solid/icons/scroll-text"
import Settings from "lucide-solid/icons/settings"
import Shield from "lucide-solid/icons/shield"
import ShieldCheck from "lucide-solid/icons/shield-check"
import Sparkles from "lucide-solid/icons/sparkles"
import SquareKanban from "lucide-solid/icons/square-kanban"
import User from "lucide-solid/icons/user"
import UserPlus from "lucide-solid/icons/user-plus"
import Users from "lucide-solid/icons/users"
import UsersRound from "lucide-solid/icons/users-round"
import Waypoints from "lucide-solid/icons/waypoints"
import Wrench from "lucide-solid/icons/wrench"

const ICONS: Readonly<Record<NavIconName, Icon>> = {
  archive: Archive,
  bell: Bell,
  building: Building,
  calendar: Calendar,
  "circle-check": CircleCheck,
  "eye-off": EyeOff,
  "file-text": FileText,
  "folder-kanban": FolderKanban,
  "git-pull-request": GitPullRequest,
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
}

/** The icon of a navigation entry, or of an installed component's page. */
export const navIcon = (name: string): Icon => ICONS[navIconName(name)]

declare module "@tanstack/solid-router" {
  interface StaticDataRouteOption {
    /** The route draws a page of its own (not a layout, a redirect or the catch-all). */
    readonly screen?: true
    /** Search results of these types open on this page; the palette searches only for those. */
    readonly opens?: ReadonlyArray<EntityType>
  }
}

const opensBelow = (route: AnyRoute): ReadonlyArray<EntityType> => [
  ...(route.options.staticData?.opens ?? []),
  ...Object.values<AnyRoute>(route.children ?? {}).flatMap(opensBelow),
]

/**
 * The types of search result that have a page here: what the routes under `route` (any route of
 * the tree: its root is found) say they open, so the list grows by itself as pages and
 * components' pages arrive. A loader has its route, not the router.
 */
export const searchableTypes = (route: AnyRoute): ReadonlyArray<EntityType> => {
  let root = route
  while (root.parentRoute !== undefined) root = root.parentRoute
  return [...new Set(opensBelow(root))]
}

/**
 * Whether the app has a page for `path`. The sidebar, the phone tab bar, the palette and the `g`
 * shortcuts list a destination only when it does: places whose screens are not built yet stay out
 * of every menu instead of leading to a placeholder.
 */
export const hasScreen = (router: AnyRouter, path: string): boolean => {
  const [pathname = "/", search = ""] = path.split("?")
  const matches = router.matchRoutes(pathname, Object.fromEntries(new URLSearchParams(search)))
  return matches.at(-1)?.staticData.screen === true
}
