import { describe, expect, test } from "bun:test"
import type { DocTree } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { doc, folder, itemId, space } from "../../test/doc-tree-fixtures.ts"
import { applyEdit } from "./tree-edits.ts"
import {
  ancestorFolders,
  buildExplorerTree,
  descendants,
  folderTitles,
  freeTitle,
  moveTargets,
  newItemParent,
  outermost,
  sortStats,
  type TreeOrder,
  visibleRows,
} from "./tree.ts"

const id = (name: string) => itemId<EntityId>(name)

const source: DocTree = {
  folders: [
    folder("Work", null, "a2"),
    folder("2026", "Work", "a0"),
    folder("Archive", null, "a4"),
  ],
  docs: [
    doc("Zeta", null, "a1", { updatedAt: new Date(3), createdAt: new Date(1) }),
    doc("alpha", null, "a3", { updatedAt: new Date(1), createdAt: new Date(3) }),
    doc("Note 10", "Work", "a1"),
    doc("Note 2", "Work", "a2"),
    doc("Plan", "2026", "a0"),
  ],
}

const titles = (tree: DocTree, order: TreeOrder, open: ReadonlyArray<string> = []) =>
  visibleRows(buildExplorerTree(tree), order, new Set(open.map(id))).map(
    (row) => `${"  ".repeat(row.depth)}${row.item.node.title}`,
  )

describe("explorer tree", () => {
  test("manual order keeps folders and docs in one stored order", () => {
    expect(titles(source, "manual")).toEqual(["Zeta", "Work", "alpha", "Archive"])
    expect(titles(source, "manual", ["Work"])).toEqual([
      "Zeta",
      "Work",
      "  2026",
      "  Note 10",
      "  Note 2",
      "alpha",
      "Archive",
    ])
  })

  test("sorted orders put folders first, names naturally and ignoring case", () => {
    expect(titles(source, "title-asc", ["Work"])).toEqual([
      "Archive",
      "Work",
      "  2026",
      "  Note 2",
      "  Note 10",
      "alpha",
      "Zeta",
    ])
    expect(titles(source, "title-desc")).toEqual(["Work", "Archive", "Zeta", "alpha"])
  })

  test("time orders sort docs by time and keep folders by name", () => {
    expect(titles(source, "updated-desc")).toEqual(["Archive", "Work", "Zeta", "alpha"])
    expect(titles(source, "updated-asc")).toEqual(["Archive", "Work", "alpha", "Zeta"])
    expect(titles(source, "created-desc")).toEqual(["Archive", "Work", "alpha", "Zeta"])
    expect(titles(source, "created-asc")).toEqual(["Archive", "Work", "Zeta", "alpha"])
  })

  test("an item whose folder is hidden shows at the top level", () => {
    const shared = { folders: [], docs: [doc("Shared", "Hidden", "a0")] }
    expect(titles(shared, "manual")).toEqual(["Shared"])
  })

  test("rows carry what a treeitem needs", () => {
    const rows = visibleRows(buildExplorerTree(source), "manual", new Set([id("Work")]))
    const work = rows.find((row) => row.item.node.title === "Work")!
    expect(work).toMatchObject({ expandable: true, expanded: true, position: 2, siblings: 4 })
    const archive = rows.find((row) => row.item.node.title === "Archive")!
    expect(archive.expandable).toBe(false)
  })

  test("an edit sorts again only the folder it touched", () => {
    const before = buildExplorerTree(source)
    const open = new Set([id("Work"), id("2026")])
    visibleRows(before, "title-asc", open)
    const renamed = applyEdit(source, space, { type: "rename", id: id("Note 2"), title: "Budget" })
    const after = buildExplorerTree(renamed, before)
    expect(after.children.get("")).toBe(before.children.get(""))
    expect(after.children.get(id("Work"))).not.toBe(before.children.get(id("Work")))
    const sorted = sortStats.sorted
    expect(visibleRows(after, "title-asc", open).map((row) => row.item.node.title)).toEqual([
      "Archive",
      "Work",
      "2026",
      "Plan",
      "Budget",
      "Note 10",
      "alpha",
      "Zeta",
    ])
    expect(sortStats.sorted).toBe(sorted + 1)
  })
})

describe("paths and selections", () => {
  const tree = buildExplorerTree(source)

  test("folders above an item, nearest first, and their titles outermost first", () => {
    expect(ancestorFolders(tree, id("Plan"))).toEqual([itemId("2026"), itemId("Work")])
    expect(folderTitles(tree, id("Plan"))).toEqual(["Work", "2026"])
    expect(descendants(tree, id("Work")).map((item) => item.node.title)).toEqual([
      "2026",
      "Plan",
      "Note 10",
      "Note 2",
    ])
  })

  test("a selection acts on its outermost items only", () => {
    expect(outermost(tree, [id("Plan"), id("Work"), id("Zeta")])).toEqual([id("Work"), id("Zeta")])
  })

  test("new notes go into the open note's folder, or the open folder", () => {
    expect(newItemParent(tree, id("Plan"), space)).toBe(id("2026"))
    expect(newItemParent(tree, id("Work"), space)).toBe(id("Work"))
    expect(newItemParent(tree, id("Zeta"), space)).toBe(space)
    expect(newItemParent(tree, null, space)).toBe(space)
  })

  test("new names do not repeat a sibling's", () => {
    const named = buildExplorerTree({
      folders: [],
      docs: [doc("Untitled", null, "a0"), doc("untitled 1", null, "a1")],
    })
    expect(freeTitle(named, space, "Untitled")).toBe("Untitled 2")
    expect(freeTitle(tree, id("Work"), "Untitled")).toBe("Untitled")
  })

  test("Move to lists the top level and the folders outside what moves, searchable by path", () => {
    const options = (query = "") =>
      moveTargets(tree, [id("2026")], space, "Docs", query).map((option) =>
        [...option.path, option.title].join("/"),
      )
    expect(options()).toEqual(["Docs", "Archive", "Work"])
    expect(moveTargets(tree, [], space, "Docs", "wo/20").map((option) => option.title)).toEqual([
      "2026",
    ])
    expect(options("arch")).toEqual(["Archive"])
  })
})
