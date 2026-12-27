/** What the explorer draws from the tree: sort names, the rows a filter keeps, a folder's note. */
import {
  childrenOf,
  ROOT,
  sortItems,
  type ExplorerItem,
  type ExplorerTree,
  type TreeOrder,
  type TreeRow,
} from "@audit/web-core/docs/tree"
import { t } from "@lingui/core/macro"

export const sortLabel = (order: TreeOrder): string => {
  switch (order) {
    case "manual":
      return t`Custom order`
    case "title-asc":
      return t`File name (A to Z)`
    case "title-desc":
      return t`File name (Z to A)`
    case "updated-desc":
      return t`Modified time (new to old)`
    case "updated-asc":
      return t`Modified time (old to new)`
    case "created-desc":
      return t`Created time (new to old)`
    case "created-asc":
      return t`Created time (old to new)`
  }
}

/** The rows a filter keeps: items whose name holds it and the folders above them, all open. */
export const filteredRows = (
  tree: ExplorerTree,
  order: TreeOrder,
  query: string,
): ReadonlyArray<TreeRow> => {
  const needle = query.toLocaleLowerCase()
  const keep = new Set<string>()
  const visit = (parent: string): boolean => {
    let any = false
    for (const item of childrenOf(tree, parent)) {
      const inside = item.kind === "folder" && visit(item.id)
      if (inside || item.node.title.toLocaleLowerCase().includes(needle)) {
        keep.add(item.id)
        any = true
      }
    }
    return any
  }
  visit(ROOT)
  const rows: TreeRow[] = []
  const walk = (parent: string, depth: number) => {
    const list = sortItems(childrenOf(tree, parent), order).filter((item) => keep.has(item.id))
    list.forEach((item, index) => {
      const open = item.kind === "folder" && childrenOf(tree, item.id).some((c) => keep.has(c.id))
      rows.push({
        item,
        depth,
        parent,
        expandable: open,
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

/** The doc inside a folder that carries its name: the folder's own note. */
export const folderNote = (tree: ExplorerTree, folder: ExplorerItem): ExplorerItem | undefined => {
  const name = folder.node.title.toLocaleLowerCase()
  return childrenOf(tree, folder.id).find(
    (item) => item.kind === "doc" && item.node.title.toLocaleLowerCase() === name,
  )
}
