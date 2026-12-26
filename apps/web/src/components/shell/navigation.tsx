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
import {
  type LiveBadge,
  type NavEntry,
  type NavIconName,
  navIconName,
  navigationEntries,
} from "@audit/web-core/navigation"
import { useStore } from "../../lib/use-store.ts"

/** The icon of each name an entry may give (`NAV_ICON_NAMES`). */
const NAV_ICONS = {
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
} as const satisfies Record<NavIconName, LucideIcon>

/** The icon for `name`; names outside `NAV_ICON_NAMES` get the generic component icon. */
export const navIcon = (name: string): LucideIcon => NAV_ICONS[navIconName(name)]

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

const noBadge = () => () => {}
const zero = () => 0

/** The current count of a live badge; 0 without one. */
export const useLiveBadge = (badge: LiveBadge | undefined): number =>
  useSyncExternalStore(badge?.subscribe ?? noBadge, badge?.count ?? zero, badge?.count ?? zero)

/** Every entry, built-in and registered at runtime; re-renders when components register. */
export const useNavigationEntries = (): ReadonlyArray<NavEntry> => useStore(navigationEntries)
