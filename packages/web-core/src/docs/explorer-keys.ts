/**
 * The explorer's keyboard, selection and drag rules, as pure functions over the rows shown: what a
 * key or a click does to the focus and the selection, which command it runs, where a drop lands
 * and whether it is allowed, when a folder opens under a hovering drag and how fast the list
 * scrolls near its edges.
 */
import type { EntityId } from "@audit/domain/ids"
import { createTypeahead, rangeFrom, stepRow } from "../list-navigation.ts"
import type { MovePlan } from "./tree-edits.ts"
import {
  childrenOf,
  type ExplorerItem,
  type ExplorerTree,
  isInside,
  outermost,
  parentKey,
  ROOT,
  sortItems,
  type TreeOrder,
  type TreeRow,
} from "./tree.ts"

/** The focused row, the end a Shift range starts from, and the selected rows. */
export interface TreeSelection {
  readonly focus: string | null
  readonly anchor: string | null
  readonly selected: ReadonlySet<string>
}

export const EMPTY_SELECTION: TreeSelection = { focus: null, anchor: null, selected: new Set() }

/** What a key asks the explorer to do besides moving the focus. */
export type TreeCommand =
  | { readonly type: "expand"; readonly id: string }
  | { readonly type: "collapse"; readonly id: string }
  /** Enter opens a note (`side`: Ctrl/⌘ Enter, beside the open one) or toggles a folder. */
  | { readonly type: "open"; readonly id: string; readonly side: boolean }
  | { readonly type: "rename"; readonly id: string }
  | { readonly type: "delete"; readonly ids: ReadonlyArray<string> }
  | { readonly type: "move"; readonly plan: MovePlan }

export interface KeyInput {
  readonly key: string
  readonly shift: boolean
  readonly alt: boolean
  /** Ctrl, or ⌘ on a Mac. */
  readonly mod: boolean
  /** When the key was pressed, for type-ahead. */
  readonly at: number
}

export interface KeyResult {
  readonly selection: TreeSelection
  readonly command?: TreeCommand | undefined
}

/** The explorer's context a key needs: the tree, its order, the rows shown and its top level. */
export interface TreeView {
  readonly tree: ExplorerTree
  readonly order: TreeOrder
  readonly rows: ReadonlyArray<TreeRow>
  /** The project or the space: the parent of the top level. */
  readonly scope: EntityId
}

const only = (id: string | null): TreeSelection => ({
  focus: id,
  anchor: id,
  selected: id === null ? new Set() : new Set([id]),
})

/**
 * Focus moved by a key, as in a multi-select tree: the selection stays as it is (Space and Shift
 * change it), and the next Shift range starts here.
 */
const moved = (selection: TreeSelection, id: string | null): TreeSelection => ({
  focus: id,
  anchor: id,
  selected: selection.selected,
})

/** The selected ids in the order the rows show them. */
export const selectedInOrder = (
  rows: ReadonlyArray<TreeRow>,
  selection: TreeSelection,
): ReadonlyArray<string> =>
  rows.filter((row) => selection.selected.has(row.item.id)).map((row) => row.item.id)

/** What a key acts on: the selection when the focused row is part of it, else the focused row. */
const targets = (rows: ReadonlyArray<TreeRow>, selection: TreeSelection) =>
  selection.focus !== null && selection.selected.has(selection.focus)
    ? selectedInOrder(rows, selection)
    : selection.focus === null
      ? []
      : [selection.focus]

/**
 * Alt+↑/↓/←/→ on `ids`: up or down past the sibling before or after them, out of their folder
 * (after it, in its parent) or into the folder just above them. Manual order only for ↑ and ↓,
 * where the order is the stored one; `undefined` when nothing would change.
 */
export const altMove = (
  view: Pick<TreeView, "tree" | "order" | "scope">,
  ids: ReadonlyArray<string>,
  key: string,
): MovePlan | undefined => {
  const { tree } = view
  const moving = outermost(tree, ids)
  const firstItem = tree.items.get(moving[0] ?? "")
  if (firstItem === undefined) return undefined
  const parent = parentKey(tree, firstItem)
  const list = sortItems(childrenOf(tree, parent), view.order)
  const set = new Set(moving)
  if (!moving.every((id) => list.some((item) => item.id === id))) return undefined
  const ordered = list.filter((item) => set.has(item.id)).map((item) => item.id as EntityId)
  const others = list.filter((item) => !set.has(item.id))
  const firstAt = list.findIndex((item) => set.has(item.id))
  const lastAt = list.findLastIndex((item) => set.has(item.id))
  const parentId = parent === ROOT ? view.scope : (parent as EntityId)
  switch (key) {
    case "ArrowUp": {
      if (view.order !== "manual" || firstAt === 0) return undefined
      const at = others.indexOf(list[firstAt - 1]!)
      return { ids: ordered, parentId, afterId: others[at - 1]?.id ?? null }
    }
    case "ArrowDown": {
      if (view.order !== "manual" || lastAt === list.length - 1) return undefined
      return { ids: ordered, parentId, afterId: list[lastAt + 1]!.id }
    }
    case "ArrowLeft": {
      if (parent === ROOT) return undefined
      const folder = tree.items.get(parent)!
      const above = tree.items.get(folder.node.parentId)?.kind === "folder"
      return {
        ids: ordered,
        parentId: above ? folder.node.parentId : view.scope,
        afterId: folder.id,
      }
    }
    case "ArrowRight": {
      const previous = list[firstAt - 1]
      if (previous?.kind !== "folder") return undefined
      return { ids: ordered, parentId: previous.id }
    }
    default:
      return undefined
  }
}

const typeahead = createTypeahead()

/**
 * What `input` does in the explorer, as WAI-ARIA's tree view: ↑/↓, Home and End move the focus
 * (with Shift, the selection follows as a range; with Ctrl/⌘, only the focus moves); → opens a
 * folder or steps into it, ← closes it or steps out to its folder; Space (with or without Ctrl/⌘)
 * toggles the focused row in the selection; Ctrl/⌘ A selects every row; Enter opens; F2 renames; Delete
 * deletes; Alt and an arrow moves; any letter jumps to the next row starting with what was typed.
 * `undefined` for a key the explorer leaves alone.
 */
export const treeKey = (
  view: TreeView,
  selection: TreeSelection,
  input: KeyInput,
): KeyResult | undefined => {
  const { rows } = view
  const index = rows.findIndex((row) => row.item.id === selection.focus)
  const row = rows[index]
  const ids = rows.map((candidate) => candidate.item.id)
  if (input.alt && input.key.startsWith("Arrow")) {
    const plan = altMove(view, targets(rows, selection), input.key)
    return plan === undefined ? { selection } : { selection, command: { type: "move", plan } }
  }
  const step = stepRow(input.key, Math.max(index, 0), rows.length)
  if (step !== undefined || ((input.key === "ArrowDown" || input.key === "Home") && index < 0)) {
    typeahead.reset()
    const to = index < 0 ? (input.key === "End" ? rows.length - 1 : 0) : step!
    const id = ids[to] ?? null
    if (input.shift) {
      const range = rangeFrom(ids, selection.anchor, Math.max(index, 0), to)
      return { selection: { focus: id, anchor: range.anchor, selected: new Set(range.selected) } }
    }
    if (input.mod) return { selection: { ...selection, focus: id } }
    return { selection: moved(selection, id) }
  }
  if (row === undefined) return undefined
  const id = row.item.id
  switch (input.key) {
    case "ArrowRight":
      if (!row.expandable) return { selection }
      if (!row.expanded) return { selection, command: { type: "expand", id } }
      return { selection: moved(selection, ids[index + 1] ?? id) }
    case "ArrowLeft": {
      if (row.expanded) return { selection, command: { type: "collapse", id } }
      return row.parent === ROOT ? { selection } : { selection: moved(selection, row.parent) }
    }
    case "Enter":
      return {
        selection: input.mod ? selection : only(id),
        command:
          row.item.kind === "folder"
            ? { type: row.expanded ? "collapse" : "expand", id }
            : { type: "open", id, side: input.mod },
      }
    case "F2":
      return { selection: only(id), command: { type: "rename", id } }
    case "Delete":
    case "Backspace":
      if (input.key === "Backspace" && !input.mod) return undefined
      return { selection, command: { type: "delete", ids: targets(rows, selection) } }
    case " ":
      return { selection: toggled(selection, id) }
    case "a":
    case "A":
      if (input.mod) {
        return { selection: { focus: id, anchor: ids[0] ?? null, selected: new Set(ids) } }
      }
  }
  if (input.key.length !== 1 || input.mod || input.alt || input.key === " ") return undefined
  const names = rows.map((candidate) => candidate.item.node.title.toLocaleLowerCase())
  const found = typeahead.find(input.key, input.at, names, index)
  return { selection: found === undefined ? selection : moved(selection, ids[found] ?? null) }
}

const toggled = (selection: TreeSelection, id: string): TreeSelection => {
  const selected = new Set(selection.selected)
  if (selected.has(id)) selected.delete(id)
  else selected.add(id)
  return { focus: id, anchor: id, selected }
}

/** A click on row `id`: alone, Ctrl/⌘ toggles it into the selection, Shift selects the range. */
export const clickSelect = (
  rows: ReadonlyArray<TreeRow>,
  selection: TreeSelection,
  id: string,
  modifiers: { readonly shift: boolean; readonly mod: boolean },
): TreeSelection => {
  if (modifiers.shift) {
    const ids: ReadonlyArray<string> = rows.map((row) => row.item.id)
    const to = ids.indexOf(id)
    const from = Math.max(ids.indexOf(selection.focus ?? ""), 0)
    const range = rangeFrom(ids, selection.anchor, from, to)
    return { focus: id, anchor: range.anchor, selected: new Set(range.selected) }
  }
  return modifiers.mod ? toggled(selection, id) : only(id)
}

/**
 * What a drag carries: the selection when the dragged row is part of it, else that row alone;
 * outermost items only, in the order shown.
 */
export const dragItems = (
  view: TreeView,
  selection: TreeSelection,
  id: string,
): ReadonlyArray<string> =>
  outermost(view.tree, selection.selected.has(id) ? selectedInOrder(view.rows, selection) : [id])

export type DropPlacement = "before" | "after" | "inside"

/**
 * Where a pointer at `fraction` (0 top, 1 bottom) of a row drops: a folder's middle half drops
 * into it, its top and bottom quarters before and after it; a note splits at half.
 */
export const dropPlacement = (item: ExplorerItem, fraction: number): DropPlacement =>
  item.kind === "folder"
    ? fraction < 0.25
      ? "before"
      : fraction > 0.75
        ? "after"
        : "inside"
    : fraction < 0.5
      ? "before"
      : "after"

/**
 * The move a drop of `dragged` on `targetId` at `placement` makes, or `undefined` when it is not
 * allowed (onto or into a dragged item, into a dragged folder's own contents, into a note) or
 * changes nothing. Outside manual order, before and after drop into the target's folder, as
 * Obsidian does: the sort decides the place.
 */
export const dropPlan = (
  view: TreeView,
  dragged: ReadonlyArray<string>,
  targetId: string,
  placement: DropPlacement,
): MovePlan | undefined => {
  const { tree } = view
  const target = tree.items.get(targetId)
  const moving = outermost(tree, dragged)
  if (target === undefined || moving.length === 0) return undefined
  if (moving.includes(targetId) || moving.some((id) => isInside(tree, targetId, id))) {
    return undefined
  }
  if (placement === "inside" && target.kind !== "folder") return undefined
  const ids = moving as ReadonlyArray<EntityId>
  const targetParent =
    tree.items.get(target.node.parentId)?.kind === "folder" ? target.node.parentId : ROOT
  const parent: EntityId =
    placement === "inside" ? target.id : targetParent === ROOT ? view.scope : target.node.parentId
  const listKey = placement === "inside" ? target.id : targetParent
  const siblings = childrenOf(tree, listKey)
  let plan: MovePlan
  if (placement === "inside" || view.order !== "manual") {
    plan = { ids, parentId: parent }
    if (moving.every((id) => siblings.some((item) => item.id === id))) return undefined
  } else {
    const others = siblings.filter((item) => !moving.includes(item.id))
    const at = others.findIndex((item) => item.id === targetId)
    const afterId = placement === "after" ? target.id : (others[at - 1]?.id ?? null)
    plan = { ids, parentId: parent, afterId }
    // Already in this place, in this order: nothing to send.
    const result = [...others]
    result.splice(
      placement === "after" ? at + 1 : at,
      0,
      ...moving.map((id) => tree.items.get(id)!),
    )
    if (
      result.length === siblings.length &&
      result.every((item, index) => item === siblings[index])
    ) {
      return undefined
    }
  }
  return plan
}

/** How long a drag hovers over a closed folder before it opens, in milliseconds. */
export const HOVER_EXPAND_MS = 600

/** The folder a drag hovers and since when. */
export interface DragHover {
  readonly id: string
  readonly since: number
}

/**
 * The hover after the pointer moved over `id` at `placement`, and the closed folder to open now
 * that it has been hovered `HOVER_EXPAND_MS` (only with `inside`).
 */
export const hoverStep = (
  hover: DragHover | null,
  row: TreeRow | undefined,
  placement: DropPlacement | null,
  now: number,
): { readonly hover: DragHover | null; readonly expand?: string | undefined } => {
  if (row === undefined || placement !== "inside" || !row.expandable || row.expanded) {
    return { hover: null }
  }
  if (hover?.id !== row.item.id) return { hover: { id: row.item.id, since: now } }
  if (now - hover.since < HOVER_EXPAND_MS) return { hover }
  return { hover: null, expand: row.item.id }
}

/** How close to the list's top or bottom edge a drag starts scrolling, in pixels. */
export const AUTOSCROLL_EDGE = 32
/** The fastest autoscroll, in pixels per frame, reached at the edge itself. */
export const AUTOSCROLL_MAX = 18

/**
 * Pixels to scroll this frame for a drag at `y` in a list spanning `top` to `bottom`: negative up,
 * positive down, faster closer to the edge, 0 away from the edges.
 */
export const autoScrollStep = (y: number, top: number, bottom: number): number => {
  const fromTop = y - top
  const fromBottom = bottom - y
  if (fromTop < AUTOSCROLL_EDGE) {
    return -Math.ceil(AUTOSCROLL_MAX * (1 - Math.max(fromTop, 0) / AUTOSCROLL_EDGE))
  }
  if (fromBottom < AUTOSCROLL_EDGE) {
    return Math.ceil(AUTOSCROLL_MAX * (1 - Math.max(fromBottom, 0) / AUTOSCROLL_EDGE))
  }
  return 0
}
