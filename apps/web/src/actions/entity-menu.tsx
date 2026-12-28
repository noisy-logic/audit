/**
 * Entity actions (web-core's `entityActions`, plain data) drawn as kit menu entries, so a card's
 * "…" menu, its context menu and the palette offer the same actions in the same order. Destructive
 * actions that ask first go through the one confirmation dialog of the app.
 */
import type { Icon } from "@audit/kit/button"
import { ConfirmDialog, TypedConfirmDialog } from "@audit/kit/dialog"
import type { MenuEntry } from "@audit/kit/menu"
import type {
  ActionConfirm,
  ActionGroup,
  ActionIcon,
  EntityAction,
} from "@audit/web-core/actions/types"
import { offeredActionsChange } from "@audit/web-core/actions/offered-change"
import Archive from "lucide-solid/icons/archive"
import ArchiveRestore from "lucide-solid/icons/archive-arrow-up"
import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowRightLeft from "lucide-solid/icons/arrow-right-left"
import ArrowUp from "lucide-solid/icons/arrow-up"
import Bell from "lucide-solid/icons/bell"
import BellOff from "lucide-solid/icons/bell-off"
import Bookmark from "lucide-solid/icons/bookmark"
import BookmarkX from "lucide-solid/icons/bookmark-x"
import Check from "lucide-solid/icons/check"
import CircleCheck from "lucide-solid/icons/circle-check"
import Copy from "lucide-solid/icons/copy"
import CornerDownRight from "lucide-solid/icons/corner-down-right"
import CornerUpLeft from "lucide-solid/icons/corner-up-left"
import ExternalLink from "lucide-solid/icons/external-link"
import FilePlus from "lucide-solid/icons/file-plus"
import FileUp from "lucide-solid/icons/file-up"
import FolderInput from "lucide-solid/icons/folder-input"
import FolderPlus from "lucide-solid/icons/folder-plus"
import KeyRound from "lucide-solid/icons/key-round"
import Link2 from "lucide-solid/icons/link-horizontal"
import Link2Off from "lucide-solid/icons/link-horizontal-off"
import ListPlus from "lucide-solid/icons/list-plus"
import LogOut from "lucide-solid/icons/log-out"
import Mail from "lucide-solid/icons/mail"
import MailOpen from "lucide-solid/icons/mail-open"
import MessageSquare from "lucide-solid/icons/message-square"
import PanelRightOpen from "lucide-solid/icons/panel-right-open"
import Pencil from "lucide-solid/icons/pencil"
import Pin from "lucide-solid/icons/pin"
import PinOff from "lucide-solid/icons/pin-off"
import RefreshCw from "lucide-solid/icons/refresh-cw"
import RotateCcw from "lucide-solid/icons/rotate-ccw"
import Settings from "lucide-solid/icons/settings"
import Shield from "lucide-solid/icons/shield"
import ShieldCheck from "lucide-solid/icons/shield-check"
import ShieldOff from "lucide-solid/icons/shield-off"
import Signal from "lucide-solid/icons/signal"
import Trash2 from "lucide-solid/icons/trash"
import UserCog from "lucide-solid/icons/user-cog"
import UserPlus from "lucide-solid/icons/user-plus"
import { createSignal, Show } from "solid-js"
import { navIcon } from "../shell/nav.ts"

const ICONS: Readonly<Record<ActionIcon, Icon>> = {
  archive: Archive,
  "archive-restore": ArchiveRestore,
  "arrow-down": ArrowDown,
  "arrow-right-left": ArrowRightLeft,
  "arrow-up": ArrowUp,
  bell: Bell,
  "bell-off": BellOff,
  bookmark: Bookmark,
  "bookmark-x": BookmarkX,
  check: Check,
  "circle-check": CircleCheck,
  copy: Copy,
  "corner-down-right": CornerDownRight,
  "corner-up-left": CornerUpLeft,
  "external-link": ExternalLink,
  "file-plus": FilePlus,
  "file-up": FileUp,
  "folder-input": FolderInput,
  "folder-plus": FolderPlus,
  "key-round": KeyRound,
  "link-2": Link2,
  "link-2-off": Link2Off,
  "list-plus": ListPlus,
  "log-out": LogOut,
  mail: Mail,
  "mail-open": MailOpen,
  "message-square": MessageSquare,
  "panel-right-open": PanelRightOpen,
  pencil: Pencil,
  pin: Pin,
  "pin-off": PinOff,
  "refresh-cw": RefreshCw,
  "rotate-ccw": RotateCcw,
  settings: Settings,
  signal: Signal,
  shield: Shield,
  "shield-check": ShieldCheck,
  "shield-off": ShieldOff,
  "trash-2": Trash2,
  "user-cog": UserCog,
  "user-plus": UserPlus,
}

// Components' actions come a moment after the first menu asks (their registry loads then) and come
// and go after. Menus built in a reactive scope read this, so one open before they came gets them.
const [offeredChange, setOfferedChange] = createSignal(offeredActionsChange.get())
offeredActionsChange.subscribe(() => setOfferedChange(offeredActionsChange.get()))

const [asking, setAsking] = createSignal<{ confirm: ActionConfirm; run: () => void }>()

/** Runs `run` once the person confirmed `confirm` in the app's confirmation dialog. */
export const askFirst = (confirm: ActionConfirm, run: () => void) => setAsking({ confirm, run })

/** The confirmation dialog destructive actions ask in; rendered once by the shell. */
export const ConfirmHost = () => (
  <Show when={asking()} keyed>
    {(current) => {
      const close = (open: boolean) => {
        if (!open) setAsking(undefined)
      }
      return (
        <Show
          when={current.confirm.typeToConfirm}
          fallback={
            <ConfirmDialog
              open
              onOpenChange={close}
              title={current.confirm.title}
              description={current.confirm.description}
              confirmLabel={current.confirm.confirmLabel}
              danger
              onConfirm={current.run}
            />
          }
        >
          {(name) => (
            <TypedConfirmDialog
              open
              onOpenChange={close}
              name={name()}
              title={current.confirm.title}
              description={current.confirm.description}
              confirmLabel={current.confirm.confirmLabel}
              onConfirm={current.run}
            />
          )}
        </Show>
      )
    }}
  </Show>
)

const entryOf = (action: EntityAction): MenuEntry =>
  action.children !== undefined
    ? {
        type: "submenu",
        label: action.label,
        icon: action.icon === undefined ? undefined : ICONS[action.icon],
        entries: action.children.map(entryOf),
      }
    : {
        label: action.label,
        icon:
          action.componentIcon !== undefined
            ? navIcon(action.componentIcon)
            : action.icon === undefined
              ? undefined
              : ICONS[action.icon],
        shortcut: action.shortcut,
        danger: action.variant === "destructive",
        disabled: action.disabled === true || action.pending === true,
        onSelect: () => {
          const run = action.run
          if (run === undefined) return
          if (action.confirm === undefined) run()
          else askFirst(action.confirm, run)
        },
      }

/**
 * The menu entries of entity actions, groups apart. `keep` leaves out actions this interface
 * cannot follow yet: one whose `href` it has no page for (`hasScreen`).
 */
export const actionEntries = (
  groups: ReadonlyArray<ActionGroup>,
  keep: (action: EntityAction) => boolean = () => true,
): ReadonlyArray<MenuEntry> => {
  // `entityActions` lists the components' actions last: arriving, they move nothing above them.
  // Destructive actions (Delete) come after all of them, in a group of their own.
  offeredChange()
  const kept = groups.map((group) => group.filter(keep))
  const destructive = (action: EntityAction) => action.variant === "destructive"
  return [
    ...kept.map((group) => group.filter((action) => !destructive(action))),
    kept.flatMap((group) => group.filter(destructive)),
  ]
    .filter((group) => group.length > 0)
    .flatMap((group, index): ReadonlyArray<MenuEntry> => [
      ...(index === 0 ? [] : [{ type: "separator" } as const]),
      ...group.map(entryOf),
    ])
}
