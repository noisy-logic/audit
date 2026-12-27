/**
 * The menu of a row of the docs explorer, as Obsidian's: open, create inside a folder, rename,
 * move, the features' entries (Export) and delete. With several rows selected, it acts on all.
 */
import type { EntityId } from "@audit/domain/ids"
import type { MenuEntry } from "@audit/kit/menu"
import type { ExplorerItem } from "@audit/web-core/docs/tree"
import { plural, t } from "@lingui/core/macro"
import FolderInput from "lucide-solid/icons/folder-input"
import FolderPlus from "lucide-solid/icons/folder-plus"
import SquarePen from "lucide-solid/icons/square-pen"
import type { ExplorerProps } from "./explorer.tsx"

export interface ItemMenu {
  readonly item: ExplorerItem
  /** What the menu acts on: the selection when the row is in it, else the row. */
  readonly ids: ReadonlyArray<string>
  readonly writable: boolean
  readonly open: ExplorerProps["open"]
  readonly create: ExplorerProps["create"]
  readonly startRename: (id: string) => void
  readonly move: (ids: ReadonlyArray<string>) => void
  readonly remove: (ids: ReadonlyArray<string>) => void
  /** The features' entries for one item, before Delete. */
  readonly extra: ReadonlyArray<MenuEntry>
}

export const itemMenuEntries = (menu: ItemMenu): ReadonlyArray<MenuEntry> => {
  const { item, ids } = menu
  const many = ids.length > 1
  const opening: ReadonlyArray<MenuEntry> =
    item.kind === "doc" && !many
      ? [
          { label: t`Open in new tab`, onSelect: () => menu.open(item.id, "new-tab") },
          { label: t`Open to the side`, onSelect: () => menu.open(item.id, "side") },
          { type: "separator" },
        ]
      : []
  const extra = many ? [] : menu.extra
  if (!menu.writable) return [...opening, ...extra]
  const creating: ReadonlyArray<MenuEntry> =
    item.kind === "folder" && !many
      ? [
          {
            label: t`New document`,
            icon: SquarePen,
            onSelect: () => void menu.create("doc", item.id as EntityId),
          },
          {
            label: t`New folder`,
            icon: FolderPlus,
            onSelect: () =>
              void menu.create("folder", item.id as EntityId).then((created) => {
                if (created !== undefined) menu.startRename(created)
              }),
          },
          { type: "separator" },
        ]
      : []
  return [
    ...opening,
    ...creating,
    ...(many
      ? []
      : [{ label: t`Rename`, shortcut: "F2", onSelect: () => menu.startRename(item.id) }]),
    { label: t`Move to…`, icon: FolderInput, onSelect: () => menu.move(ids) },
    ...extra,
    { type: "separator" },
    {
      label: many
        ? plural(ids.length, { one: "Delete # item", other: "Delete # items" })
        : t`Delete`,
      danger: true,
      onSelect: () => menu.remove(ids),
    },
  ]
}
