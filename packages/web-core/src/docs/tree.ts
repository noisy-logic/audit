/**
 * The docs explorer's tree, as in Obsidian: folders and docs of one project (or the space) nested
 * by `parentId`. Built from the server's `DocTree`; a new answer or an optimistic edit rebuilds
 * the index, but every parent whose items did not change keeps its list (same array), so its
 * sorted order is reused and only the changed folders are sorted again.
 */
import type { DocNode, DocTree, FolderNode } from "@audit/domain/docs/schema"
import type { DocId, EntityId, FolderId } from "@audit/domain/ids"

export type ExplorerItem =
  | { readonly kind: "folder"; readonly id: FolderId; readonly node: FolderNode }
  | { readonly kind: "doc"; readonly id: DocId; readonly node: DocNode }

/** The key of the top level: items whose parent is not in the tree. */
export const ROOT = ""

export interface ExplorerTree {
  readonly source: DocTree
  readonly items: ReadonlyMap<string, ExplorerItem>
  /** Each parent's items (`ROOT` for the top level) in their stored order. */
  readonly children: ReadonlyMap<string, ReadonlyArray<ExplorerItem>>
}

/** How the explorer orders siblings: stored order, name, last change or creation. */
export type TreeOrder =
  | "manual"
  | "title-asc"
  | "title-desc"
  | "updated-desc"
  | "updated-asc"
  | "created-desc"
  | "created-asc"

/** One item per node object, so an unchanged node keeps its item across rebuilds. */
const itemOf = new WeakMap<FolderNode | DocNode, ExplorerItem>()

const folderItem = (node: FolderNode): ExplorerItem => {
  const known = itemOf.get(node)
  if (known !== undefined) return known
  const item: ExplorerItem = { kind: "folder", id: node.id, node }
  itemOf.set(node, item)
  return item
}

const docItem = (node: DocNode): ExplorerItem => {
  const known = itemOf.get(node)
  if (known !== undefined) return known
  const item: ExplorerItem = { kind: "doc", id: node.id, node }
  itemOf.set(node, item)
  return item
}

/** Stored order, as the server lists siblings: position byte by byte, then id. */
export const byPosition = (a: ExplorerItem, b: ExplorerItem): number =>
  a.node.position < b.node.position
    ? -1
    : a.node.position > b.node.position
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0

const sameItems = (a: ReadonlyArray<ExplorerItem>, b: ReadonlyArray<ExplorerItem>) =>
  a.length === b.length && a.every((item, index) => item === b[index])

/**
 * Indexes `source`. With `previous`, every parent whose items are the same objects in the same
 * order keeps its previous array, which keeps the sorted orders cached for it.
 */
export const buildExplorerTree = (source: DocTree, previous?: ExplorerTree): ExplorerTree => {
  const items = new Map<string, ExplorerItem>()
  for (const folder of source.folders) items.set(folder.id, folderItem(folder))
  for (const doc of source.docs) items.set(doc.id, docItem(doc))
  const lists = new Map<string, ExplorerItem[]>()
  for (const item of items.values()) {
    const parent = items.get(item.node.parentId)?.kind === "folder" ? item.node.parentId : ROOT
    const list = lists.get(parent)
    if (list === undefined) lists.set(parent, [item])
    else list.push(item)
  }
  const children = new Map<string, ReadonlyArray<ExplorerItem>>()
  for (const [parent, list] of lists) {
    list.sort(byPosition)
    const before = previous?.children.get(parent)
    children.set(parent, before !== undefined && sameItems(before, list) ? before : list)
  }
  return { source, items, children }
}

const built = new WeakMap<DocTree, ExplorerTree>()
let lastBuilt: ExplorerTree | undefined

/**
 * The explorer tree of a cached `DocTree`, built once per answer and reusing the last tree built
 * for the lists that did not change.
 */
export const explorerTree = (source: DocTree): ExplorerTree => {
  const known = built.get(source)
  if (known !== undefined) return known
  const tree = buildExplorerTree(source, lastBuilt)
  built.set(source, tree)
  lastBuilt = tree
  return tree
}

const NONE: ReadonlyArray<ExplorerItem> = []

/** The items directly inside `parentId` (`ROOT` for the top level), in stored order. */
export const childrenOf = (tree: ExplorerTree, parentId: string): ReadonlyArray<ExplorerItem> =>
  tree.children.get(parentId) ?? NONE

/** The key `item` is listed under: its folder, or `ROOT`. */
export const parentKey = (tree: ExplorerTree, item: ExplorerItem): string =>
  tree.items.get(item.node.parentId)?.kind === "folder" ? item.node.parentId : ROOT

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })

const byName = (a: ExplorerItem, b: ExplorerItem) =>
  collator.compare(a.node.title, b.node.title) || byPosition(a, b)

const time = (item: ExplorerItem, field: "updatedAt" | "createdAt") => item.node[field].getTime()

/**
 * Obsidian's orders: folders first, by name; docs by name or time. Time orders keep folders by
 * name, as Obsidian does.
 */
const compareFor = (order: Exclude<TreeOrder, "manual">) => {
  const docs = (a: ExplorerItem, b: ExplorerItem): number => {
    switch (order) {
      case "title-asc":
        return byName(a, b)
      case "title-desc":
        return byName(b, a)
      case "updated-desc":
        return time(b, "updatedAt") - time(a, "updatedAt") || byName(a, b)
      case "updated-asc":
        return time(a, "updatedAt") - time(b, "updatedAt") || byName(a, b)
      case "created-desc":
        return time(b, "createdAt") - time(a, "createdAt") || byName(a, b)
      case "created-asc":
        return time(a, "createdAt") - time(b, "createdAt") || byName(a, b)
    }
  }
  return (a: ExplorerItem, b: ExplorerItem): number => {
    if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1
    if (a.kind === "folder" && order !== "title-desc") return byName(a, b)
    return docs(a, b)
  }
}

const sortedLists = new WeakMap<
  ReadonlyArray<ExplorerItem>,
  Map<TreeOrder, ReadonlyArray<ExplorerItem>>
>()

/** How many sibling lists were sorted, for the benchmark and tests of the cache. */
export const sortStats = { sorted: 0 }

/** A list in `order`; sorted once per list and order. */
export const sortItems = (
  list: ReadonlyArray<ExplorerItem>,
  order: TreeOrder,
): ReadonlyArray<ExplorerItem> => {
  if (order === "manual" || list.length < 2) return list
  let byOrder = sortedLists.get(list)
  if (byOrder === undefined) {
    byOrder = new Map()
    sortedLists.set(list, byOrder)
  }
  const known = byOrder.get(order)
  if (known !== undefined) return known
  sortStats.sorted++
  const sorted = list.toSorted(compareFor(order))
  byOrder.set(order, sorted)
  return sorted
}

/** One row of the explorer as drawn, with what a tree row's ARIA attributes need. */
export interface TreeRow {
  readonly item: ExplorerItem
  readonly depth: number
  /** The folder above it in the tree, `ROOT` at the top. */
  readonly parent: string
  /** A folder with items inside. */
  readonly expandable: boolean
  readonly expanded: boolean
  /** 1-based place among its siblings and their count (`aria-posinset`, `aria-setsize`). */
  readonly position: number
  readonly siblings: number
}

/** The rows shown: depth first, in `order`, skipping what is inside folders not expanded. */
export const visibleRows = (
  tree: ExplorerTree,
  order: TreeOrder,
  expanded: ReadonlySet<string>,
): ReadonlyArray<TreeRow> => {
  const rows: TreeRow[] = []
  const walk = (parent: string, depth: number) => {
    const list = sortItems(childrenOf(tree, parent), order)
    list.forEach((item, index) => {
      const inside = item.kind === "folder" ? childrenOf(tree, item.id).length : 0
      const open = inside > 0 && expanded.has(item.id)
      rows.push({
        item,
        depth,
        parent,
        expandable: inside > 0,
        expanded: open,
        position: index + 1,
        siblings: list.length,
      })
      if (open) walk(item.id, depth + 1)
    })
  }
  walk(ROOT, 0)
  return rows
}

/** The folders above `id` in the tree, nearest first. */
export const ancestorFolders = (tree: ExplorerTree, id: string): ReadonlyArray<FolderId> => {
  const out: FolderId[] = []
  let parent = tree.items.get(id)?.node.parentId
  while (parent !== undefined) {
    const item = tree.items.get(parent)
    if (item?.kind !== "folder" || out.includes(item.id)) break
    out.push(item.id)
    parent = item.node.parentId
  }
  return out
}

/** The titles of the folders above `id`, outermost first. */
export const folderTitles = (tree: ExplorerTree, id: string): ReadonlyArray<string> =>
  ancestorFolders(tree, id)
    .map((folderId) => tree.items.get(folderId)?.node.title ?? "")
    .toReversed()

/** Everything inside `id` (nothing for a doc), depth first. */
export const descendants = (tree: ExplorerTree, id: string): ReadonlyArray<ExplorerItem> => {
  const out: ExplorerItem[] = []
  const walk = (parent: string) => {
    for (const item of childrenOf(tree, parent)) {
      out.push(item)
      if (item.kind === "folder") walk(item.id)
    }
  }
  if (tree.items.get(id)?.kind === "folder") walk(id)
  return out
}

/** Whether `id` sits inside folder `folderId`, at any depth. */
export const isInside = (tree: ExplorerTree, id: string, folderId: string): boolean =>
  ancestorFolders(tree, id).includes(folderId as FolderId)

/**
 * `ids` without the ones inside another of them: a folder moves, deletes or copies what is in it,
 * so only the outermost items are acted on. Keeps the order of `ids`.
 */
export const outermost = (
  tree: ExplorerTree,
  ids: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const chosen = new Set(ids)
  return ids.filter(
    (id) => tree.items.has(id) && !ancestorFolders(tree, id).some((above) => chosen.has(above)),
  )
}

/**
 * Where a new note or folder goes, as Obsidian's "same folder as current file": the folder of the
 * open doc (or the open folder itself) when the caller sees it, else `scope` (the project or the
 * space).
 */
export const newItemParent = (
  tree: ExplorerTree,
  openId: string | null,
  scope: EntityId,
): EntityId => {
  if (openId === null) return scope
  const open = tree.items.get(openId)
  if (open?.kind === "folder") return open.id
  const parent = open === undefined ? undefined : tree.items.get(open.node.parentId)
  return parent?.kind === "folder" ? parent.id : scope
}

/** "Untitled", then "Untitled 1", "Untitled 2"…: the first name no item of `parent` has. */
export const freeTitle = (tree: ExplorerTree, parent: string, base: string): string => {
  const key = tree.items.get(parent)?.kind === "folder" ? parent : ROOT
  const taken = new Set(childrenOf(tree, key).map((item) => item.node.title.toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let n = 1; ; n++) {
    const candidate = `${base} ${n}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

/** A folder "Move to" can choose, with its path for the chooser's list and search. */
export interface MoveTargetOption {
  /** The folder, or the project or space for the top level. */
  readonly id: EntityId
  readonly title: string
  /** Titles of the folders above it, outermost first; empty at the top level. */
  readonly path: ReadonlyArray<string>
  readonly depth: number
}

/**
 * The places `moving` can go, as Obsidian's "Move file to…": the top level (`scope`, titled
 * `scopeTitle`) and every folder not moving and not inside one that moves, in name order. `query`
 * keeps those whose path (`Folder/Sub`) contains every `/`-separated part in order.
 */
export const moveTargets = (
  tree: ExplorerTree,
  moving: ReadonlyArray<string>,
  scope: EntityId,
  scopeTitle: string,
  query = "",
): ReadonlyArray<MoveTargetOption> => {
  const blocked = new Set(moving)
  const out: MoveTargetOption[] = [{ id: scope, title: scopeTitle, path: [], depth: 0 }]
  const walk = (parent: string, path: ReadonlyArray<string>) => {
    for (const item of sortItems(childrenOf(tree, parent), "title-asc")) {
      if (item.kind !== "folder" || blocked.has(item.id)) continue
      out.push({ id: item.id, title: item.node.title, path, depth: path.length + 1 })
      walk(item.id, [...path, item.node.title])
    }
  }
  walk(ROOT, [])
  const terms = query
    .toLowerCase()
    .split("/")
    .map((term) => term.trim())
    .filter((term) => term !== "")
  if (terms.length === 0) return out
  return out.filter((option) => matchesInOrder([...option.path, option.title], terms))
}

/** Whether each term is found, in order, in a later segment than the one before it. */
export const matchesInOrder = (
  segments: ReadonlyArray<string | null>,
  terms: ReadonlyArray<string>,
): boolean => {
  let at = 0
  for (const term of terms) {
    while (at < segments.length && segments[at]?.toLowerCase().includes(term) !== true) at++
    if (at === segments.length) return false
    at++
  }
  return true
}
