/**
 * The explorer's header, as Obsidian's file pane: new note, new folder, sort and collapse all, and
 * one menu for the rest (templates, other projects, today's note, reveal, the vault). Five buttons
 * at most, so the header stays quiet at any width.
 */
import { IconButton } from "@audit/kit/button"
import { Menu, type MenuEntry } from "@audit/kit/menu"
import type { TreeOrder } from "@audit/web-core/docs/tree"
import { TREE_SORTS } from "@audit/web-core/docs/workspace-layout"
import { t } from "@lingui/core/macro"
import ArrowDownUp from "lucide-solid/icons/arrow-down-up"
import ChevronsDownUp from "lucide-solid/icons/chevrons-down-up"
import Crosshair from "lucide-solid/icons/crosshair"
import Ellipsis from "lucide-solid/icons/ellipsis"
import FolderPlus from "lucide-solid/icons/folder-plus"
import SquarePen from "lucide-solid/icons/square-pen"
import { Show } from "solid-js"
import { sortLabel } from "./explorer-rows.ts"

export interface ExplorerToolbarProps {
  readonly writable: boolean
  readonly order: TreeOrder
  readonly onOrder: (order: TreeOrder) => void
  readonly onNew: (kind: "doc" | "folder") => void
  /** More ways to create: templates, other projects, today's note. */
  readonly newEntries: ReadonlyArray<MenuEntry>
  readonly canReveal: boolean
  readonly onReveal: () => void
  readonly onCollapseAll: () => void
  /** What other parts of the workspace add to the menu (the vault). */
  readonly toolEntries: ReadonlyArray<MenuEntry>
  /** The menu opened: what it offers may be asked for now. */
  readonly onMoreOpen: () => void
}

export const ExplorerToolbar = (props: ExplorerToolbarProps) => {
  const more = (): ReadonlyArray<MenuEntry> => [
    ...(props.newEntries.length > 0
      ? [
          { type: "group" as const, label: t`New doc`, entries: props.newEntries },
          { type: "separator" as const },
        ]
      : []),
    {
      label: t`Reveal the open doc`,
      icon: Crosshair,
      disabled: !props.canReveal,
      onSelect: () => props.onReveal(),
    },
    ...(props.toolEntries.length > 0 ? [{ type: "separator" as const }, ...props.toolEntries] : []),
  ]
  return (
    <div class="flex h-11 shrink-0 items-center gap-0.5 px-2">
      <h2 class="min-w-0 flex-1 truncate ps-1 text-sm font-medium text-fg-subtle">{t`Docs`}</h2>
      <Show when={props.writable}>
        <IconButton
          label={t`New doc`}
          icon={SquarePen}
          size="sm"
          shortcut="Ctrl Alt N"
          onClick={() => props.onNew("doc")}
        />
        <IconButton
          label={t`New folder`}
          icon={FolderPlus}
          size="sm"
          onClick={() => props.onNew("folder")}
        />
      </Show>
      <Menu
        placement="bottom-end"
        entries={[
          {
            type: "radio",
            value: props.order,
            options: TREE_SORTS.map((order) => ({ value: order, label: sortLabel(order) })),
            onChange: (value) => props.onOrder(value as TreeOrder),
            closeOnSelect: true,
          },
        ]}
        trigger={(trigger) => (
          <IconButton {...trigger} label={t`Change sort order`} icon={ArrowDownUp} size="sm" />
        )}
      />
      <IconButton
        label={t`Collapse all`}
        icon={ChevronsDownUp}
        size="sm"
        onClick={() => props.onCollapseAll()}
      />
      <Menu
        placement="bottom-end"
        entries={more()}
        onOpenChange={(open) => {
          if (open) props.onMoreOpen()
        }}
        trigger={(trigger) => (
          <IconButton {...trigger} label={t`More file actions`} icon={Ellipsis} size="sm" />
        )}
      />
    </div>
  )
}
