import { describe, expect, test } from "bun:test"
import type { DocTree } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { doc, folder, itemId, projectId, space } from "../../test/doc-tree-fixtures.ts"
import { applyEdit, subtreeNodes } from "./tree-edits.ts"
import { buildExplorerTree, visibleRows } from "./tree.ts"

const id = (name: string) => itemId<EntityId>(name)

const source: DocTree = {
  folders: [folder("Work", null, "a3"), folder("Sub", "Work", "a3")],
  docs: [doc("Alpha", null, "a1"), doc("Beta", "Work", "a1"), doc("Gamma", "Sub", "a1")],
}

const shown = (tree: DocTree) =>
  visibleRows(
    buildExplorerTree(tree),
    "manual",
    new Set(tree.folders.map((candidate) => candidate.id)),
  ).map((row) => `${"  ".repeat(row.depth)}${row.item.node.title}`)

describe("optimistic edits", () => {
  test("create places a new item where the server would", () => {
    const created = applyEdit(source, space, {
      type: "create",
      kind: "folder",
      id: id("New"),
      parentId: id("Work"),
      title: "New",
      afterId: id("Beta"),
      by: null,
      at: new Date(0),
    })
    expect(shown(created)).toEqual(["Alpha", "Work", "  Beta", "  New", "  Sub", "    Gamma"])
  })

  test("a move carries what is inside the folder and keeps the others' objects", () => {
    const moved = applyEdit(source, space, {
      type: "move",
      plan: { ids: [id("Sub"), id("Alpha")], parentId: space, afterId: null },
      nodes: new Map(),
    })
    expect(shown(moved)).toEqual(["Sub", "  Gamma", "Alpha", "Work", "  Beta"])
    expect(moved.docs.find((node) => node.id === id("Beta"))).toBe(source.docs[1])
  })

  test("a folder never moves into itself", () => {
    const edit = {
      type: "move",
      plan: { ids: [id("Work")], parentId: id("Sub") },
      nodes: new Map(),
    } as const
    expect(applyEdit(source, space, edit)).toBe(source)
  })

  test("a move to another project leaves this tree and lands in that one", () => {
    const nodes = new Map(subtreeNodes(source, [id("Work")]).map((node) => [node.id, node]))
    const plan = { ids: [id("Work")], parentId: projectId }
    const left = applyEdit(source, space, { type: "move", plan, nodes })
    expect(shown(left)).toEqual(["Alpha"])
    const target = applyEdit({ folders: [], docs: [] }, projectId, { type: "move", plan, nodes })
    expect(shown(target)).toEqual(["Work", "  Beta", "  Sub", "    Gamma"])
    expect(new Set([...target.folders, ...target.docs].map((node) => node.projectId))).toEqual(
      new Set([projectId]),
    )
  })

  test("delete takes what is inside; put brings it back or swaps a temporary id", () => {
    const removed = subtreeNodes(source, [id("Sub")])
    const deleted = applyEdit(source, space, { type: "delete", ids: [id("Sub")] })
    expect(shown(deleted)).toEqual(["Alpha", "Work", "  Beta"])
    const back = applyEdit(deleted, space, { type: "put", nodes: removed })
    expect(shown(back)).toEqual(shown(source))
    const server = doc("Final", null, "a5")
    const swapped = applyEdit(source, space, { type: "put", nodes: [server], drop: id("Alpha") })
    expect(shown(swapped)).toEqual(["Work", "  Beta", "  Sub", "    Gamma", "Final"])
  })

  test("rename and restrict change one node", () => {
    const renamed = applyEdit(source, space, { type: "rename", id: id("Beta"), title: "B" })
    expect(renamed.docs.find((node) => node.id === id("Beta"))?.title).toBe("B")
    expect(renamed.folders).toBe(source.folders)
    const restricted = applyEdit(source, space, {
      type: "restrict",
      id: id("Work"),
      restricted: true,
    })
    expect(restricted.folders.find((node) => node.id === id("Work"))?.restricted).toBe(true)
  })
})
