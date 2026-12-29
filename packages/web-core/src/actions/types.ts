import type { ColumnId } from "@audit/domain/ids"
import type { ChannelSummary, Message } from "@audit/domain/chat/schema"
import type { EntityRef, DocNode, FolderNode } from "@audit/domain/docs/schema"
import type { AccessConfirmation } from "../docs/explorer-mutations.ts"
import type { Member } from "@audit/domain/identity/schema"
import type { Notification } from "@audit/domain/notifications/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { TaskCard } from "@audit/domain/tasks/schema"

/** The icons actions name (Lucide's names); the interface maps each to its icon component. */
export type ActionIcon =
  | "archive"
  | "archive-restore"
  | "arrow-down"
  | "arrow-right-left"
  | "arrow-up"
  | "bell"
  | "bell-off"
  | "bookmark"
  | "bookmark-x"
  | "check"
  | "circle-check"
  | "copy"
  | "corner-down-right"
  | "corner-up-left"
  | "external-link"
  | "file-plus"
  | "file-up"
  | "folder-input"
  | "folder-plus"
  | "key-round"
  | "link-2"
  | "link-2-off"
  | "list-plus"
  | "log-out"
  | "mail"
  | "mail-open"
  | "message-square"
  | "panel-right-open"
  | "pencil"
  | "pin"
  | "pin-off"
  | "refresh-cw"
  | "rotate-ccw"
  | "settings"
  | "signal"
  | "shield"
  | "shield-check"
  | "shield-off"
  | "trash-2"
  | "user-cog"
  | "user-plus"

/** Text shown in the shared confirm dialog before a destructive action runs. */
export interface ActionConfirm {
  readonly title: string
  readonly description: string
  readonly confirmLabel: string
  /** When set, the user must type this exact text (e.g. a project's name) before confirming. */
  readonly typeToConfirm?: string | undefined
}

export interface EntityAction {
  readonly id: string
  readonly label: string
  readonly icon?: ActionIcon | undefined
  /** A component's action: the Lucide icon its manifest names, drawn as navigation draws one. */
  readonly componentIcon?: string | undefined
  readonly shortcut?: string | undefined
  readonly variant?: "default" | "destructive" | undefined
  readonly disabled?: boolean | undefined
  /** Shown as a trailing description when `disabled` is set. */
  readonly disabledReason?: string | undefined
  /** Data this action depends on is still loading; the item shows a spinner and is disabled. */
  readonly pending?: boolean | undefined
  readonly run?: (() => void) | undefined
  /** The app page `run` opens: an interface without that page leaves the action out. */
  readonly href?: string | undefined
  /** Destructive actions set this; the menu runs `run` only after the confirm dialog. */
  readonly confirm?: ActionConfirm | undefined
  readonly children?: ReadonlyArray<EntityAction> | undefined
}

/** A group renders separated from the next one. */
export type ActionGroup = ReadonlyArray<EntityAction>

/** A board column the card may move to. */
export interface MoveColumn {
  readonly id: ColumnId
  readonly name: string
}

/**
 * The targets features add, by kind: a feature declares its own by augmenting this interface
 * (`declare module ".../actions/types.ts"`) and registers their actions with `registerWebFeature`
 * (`actions`). Each value carries its `kind`.
 */
export interface FeatureTargets {}

/**
 * What a menu acts on. Callbacks exist only where the dialog that the action opens is owned by
 * the view showing the menu; the actions never open dialogs themselves.
 */
export type EntityTarget = CoreTarget | FeatureTargets[keyof FeatureTargets]

/** The targets of the core's own kinds. */
type CoreTarget =
  | {
      readonly kind: "task"
      readonly task: TaskCard
      /** Columns of the card's board, for "Move to". Omitted when the caller has no board. */
      readonly columns?: ReadonlyArray<MoveColumn> | undefined
      /** The project whose pages are open: its tasks are named by number alone ("#34"). */
      readonly within?: string | null | undefined
    }
  | {
      readonly kind: "doc"
      readonly doc: DocNode
      readonly projectSlug?: string | undefined
      readonly onRename?: (() => void) | undefined
      /** Opens the "Move to…" chooser (`moveTargets`) for the doc. */
      readonly onMoveTo?: (() => void) | undefined
      /** Shows the confirmation of a move that changes who can see the doc; else a notice. */
      readonly onAccessChange?: ((confirmation: AccessConfirmation) => void) | undefined
      readonly onOpenSide?: (() => void) | undefined
      readonly onOpenTab?: (() => void) | undefined
      readonly onOpenProperties?: (() => void) | undefined
      /** Opens the doc in a second tab group below the main one. Docs workspace only. */
      readonly onOpenBelow?: (() => void) | undefined
      /** Adds or removes the doc from the reader's bookmarks; `bookmarked` says which. */
      readonly onToggleBookmark?: (() => void) | undefined
      readonly bookmarked?: boolean | undefined
      /** Pins or unpins the doc's tab; `pinned` says which. Tab menus only. */
      readonly onTogglePin?: (() => void) | undefined
      readonly pinned?: boolean | undefined
      /** Closes the doc's tab, or every other tab of its group. Tab menus only. */
      readonly onCloseTab?: (() => void) | undefined
      readonly onCloseOthers?: (() => void) | undefined
      /** Shows and selects the doc in the file tree. */
      readonly onReveal?: (() => void) | undefined
    }
  | {
      readonly kind: "folder"
      readonly folder: FolderNode
      readonly projectSlug?: string | undefined
      readonly onRename?: (() => void) | undefined
      /** Creates a note or a folder inside it, then starts renaming it. */
      readonly onNewNote?: (() => void) | undefined
      readonly onNewFolder?: (() => void) | undefined
      /** Opens the "Move to…" chooser (`moveTargets`) for the folder. */
      readonly onMoveTo?: (() => void) | undefined
      /** Opens who can see the folder: its restriction and grants. */
      readonly onShare?: (() => void) | undefined
      readonly onImportVault?: (() => void) | undefined
      /** Shows the folder in the explorer, opening the folders above it. */
      readonly onReveal?: (() => void) | undefined
      /** Shows the confirmation of a move that changes who can see it; else a notice. */
      readonly onAccessChange?: ((confirmation: AccessConfirmation) => void) | undefined
    }
  | {
      readonly kind: "project"
      readonly project: ProjectSummary
      /** Runs after a successful delete, so the view can navigate away. */
      readonly onDeleted?: (() => void) | undefined
    }
  | {
      readonly kind: "channel"
      readonly channel: ChannelSummary
      readonly onSettings?: (() => void) | undefined
    }
  | {
      readonly kind: "message"
      readonly message: Message
      readonly channelId: string
      readonly canPin: boolean
      readonly onReply?: (() => void) | undefined
      readonly onCreateTask?: (() => void) | undefined
      readonly onEdit?: (() => void) | undefined
    }
  | {
      readonly kind: "member"
      readonly member: Member
      readonly onOpenChannel?: (() => void) | undefined
      readonly onOpenNotes?: (() => void) | undefined
      readonly onResetLink?: ((url: string) => void) | undefined
    }
  | {
      readonly kind: "notification"
      readonly notification: Notification
      /** Bulk selection: when set, the group applies to every item. */
      readonly items?: ReadonlyArray<Notification> | undefined
      readonly onOpen?: (() => void) | undefined
    }
  | {
      readonly kind: "entity"
      readonly ref: EntityRef
      /** Fallback link for refs that carry no route data, e.g. search hits (`url`). */
      readonly href?: string | undefined
      /** The link exactly as shown, e.g. a wikilink to a heading; wins over the ref's own route. */
      readonly linkHref?: string | undefined
    }
  | {
      /** A page that is no entity, e.g. a tag: Open and Copy link. */
      readonly kind: "link"
      readonly href: string
    }

/** The target of one kind. */
export type TargetOf<Kind extends EntityTarget["kind"]> = Extract<EntityTarget, { kind: Kind }>

/** Data an action list reads, as the interface's query for it has it. */
export interface Loaded<T> {
  readonly data: T | undefined
  /** The query is loading now (a query that is not running is not pending). */
  readonly pending: boolean
}
