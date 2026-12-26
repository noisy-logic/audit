import { describe, expect, test } from "bun:test"
import type { DocSwitchHit, DocTree } from "@audit/domain/docs/schema"
import type { EntityId, FolderId } from "@audit/domain/ids"
import { doc, folder, itemId, space } from "../../test/doc-tree-fixtures.ts"
import {
  autoScrollStep,
  clickSelect,
  dropPlacement,
  dropPlan,
  EMPTY_SELECTION,
  HOVER_EXPAND_MS,
  hoverStep,
  type KeyInput,
  treeKey,
  type TreeSelection,
  type TreeView,
} from "./explorer-keys.ts"
import { collapseAllIn, parseExpanded, pruneIn, revealIn, setExpandedIn } from "./explorer-state.ts"
import { breadcrumbs, filterSwitcherHits, parseSwitcherQuery, tabTitles } from "./folder-path.ts"
import { buildExplorerTree, type TreeOrder, visibleRows } from "./tree.ts"

const id = (name: string) => itemId<EntityId>(name)

const source: DocTree = {
  folders: [folder("Work", null, "a1"), folder("Sub", "Work", "a2"), folder("Empty", null, "a3")],
  docs: [
    doc("Alpha", null, "a0"),
    doc("Beta", "Work", "a0"),
    doc("Gamma", "Work", "a1"),
    doc("Delta", null, "a4"),
  ],
}
const tree = buildExplorerTree(source)

const view = (open: ReadonlyArray<string> = [], order: TreeOrder = "manual"): TreeView => ({
  tree,
  order,
  scope: space,
  rows: visibleRows(tree, order, new Set(open.map(id))),
})

const press = (key: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key,
  shift: false,
  alt: false,
  mod: false,
  at: 0,
  ...extra,
})

const focusOn = (name: string): TreeSelection => ({
  focus: id(name),
  anchor: id(name),
  selected: new Set([id(name)]),
})

const names = (ids: Iterable<string>) =>
  [...ids].map((key) => tree.items.get(key)?.node.title ?? key)

describe("explorer keyboard", () => {
  test("arrows, Home and End move the focus over the rows shown", () => {
    const shown = view(["Work"])
    expect(treeKey(shown, EMPTY_SELECTION, press("ArrowDown"))?.selection.focus).toBe(id("Alpha"))
    expect(treeKey(shown, focusOn("Alpha"), press("ArrowDown"))?.selection.focus).toBe(id("Work"))
    expect(treeKey(shown, focusOn("Work"), press("ArrowDown"))?.selection.focus).toBe(id("Beta"))
    expect(treeKey(shown, focusOn("Beta"), press("End"))?.selection.focus).toBe(id("Delta"))
    expect(treeKey(shown, focusOn("Delta"), press("Home"))?.selection.focus).toBe(id("Alpha"))
  })

  test("right opens a folder then steps in; left closes it then steps out", () => {
    expect(treeKey(view(), focusOn("Work"), press("ArrowRight"))?.command).toEqual({
      type: "expand",
      id: id("Work"),
    })
    expect(treeKey(view(["Work"]), focusOn("Work"), press("ArrowRight"))?.selection.focus).toBe(
      id("Beta"),
    )
    expect(treeKey(view(["Work"]), focusOn("Beta"), press("ArrowLeft"))?.selection.focus).toBe(
      id("Work"),
    )
    expect(treeKey(view(["Work"]), focusOn("Work"), press("ArrowLeft"))?.command).toEqual({
      type: "collapse",
      id: id("Work"),
    })
  })

  test("Enter opens a note or toggles a folder; F2 renames; Delete deletes the selection", () => {
    expect(treeKey(view(), focusOn("Alpha"), press("Enter", { mod: true }))?.command).toEqual({
      type: "open",
      id: id("Alpha"),
      side: true,
    })
    expect(treeKey(view(), focusOn("Work"), press("Enter"))?.command?.type).toBe("expand")
    expect(treeKey(view(), focusOn("Alpha"), press("F2"))?.command).toEqual({
      type: "rename",
      id: id("Alpha"),
    })
    const two = {
      focus: id("Delta"),
      anchor: id("Alpha"),
      selected: new Set([id("Alpha"), id("Delta")]),
    }
    expect(treeKey(view(), two, press("Delete"))?.command).toEqual({
      type: "delete",
      ids: [id("Alpha"), id("Delta")],
    })
    expect(treeKey(view(), focusOn("Alpha"), press("Backspace"))).toBeUndefined()
  })

  test("Shift extends a range, Ctrl moves the focus alone and Ctrl+Space toggles", () => {
    const range = treeKey(view(), focusOn("Alpha"), press("ArrowDown", { shift: true }))!
    expect(names(range.selection.selected)).toEqual(["Alpha", "Work"])
    const wider = treeKey(view(), range.selection, press("ArrowDown", { shift: true }))!
    expect(names(wider.selection.selected)).toEqual(["Alpha", "Work", "Empty"])
    const moved = treeKey(view(), focusOn("Alpha"), press("ArrowDown", { mod: true }))!
    expect(moved.selection.focus).toBe(id("Work"))
    expect(names(moved.selection.selected)).toEqual(["Alpha"])
    const toggled = treeKey(view(), moved.selection, press(" ", { mod: true }))!
    expect(names(toggled.selection.selected)).toEqual(["Alpha", "Work"])
  })

  test("typing jumps to the next row starting with the letters", () => {
    expect(treeKey(view(), focusOn("Alpha"), press("d", { at: 10_000 }))?.selection.focus).toBe(
      id("Delta"),
    )
    expect(treeKey(view(), focusOn("Alpha"), press("e", { at: 20_000 }))?.selection.focus).toBe(
      id("Empty"),
    )
  })

  test("Alt and an arrow moves the selection among its siblings, out and in", () => {
    const shown = view(["Work"])
    expect(treeKey(shown, focusOn("Gamma"), press("ArrowUp", { alt: true }))?.command).toEqual({
      type: "move",
      plan: { ids: [id("Gamma")], parentId: id("Work"), afterId: null },
    })
    expect(treeKey(shown, focusOn("Beta"), press("ArrowDown", { alt: true }))?.command).toEqual({
      type: "move",
      plan: { ids: [id("Beta")], parentId: id("Work"), afterId: id("Gamma") },
    })
    expect(treeKey(shown, focusOn("Beta"), press("ArrowLeft", { alt: true }))?.command).toEqual({
      type: "move",
      plan: { ids: [id("Beta")], parentId: space, afterId: id("Work") },
    })
    expect(treeKey(shown, focusOn("Delta"), press("ArrowRight", { alt: true }))?.command).toEqual({
      type: "move",
      plan: { ids: [id("Delta")], parentId: id("Empty") },
    })
    expect(
      treeKey(shown, focusOn("Alpha"), press("ArrowUp", { alt: true }))?.command,
    ).toBeUndefined()
    // Sorted by name, the order is the sort's: up and down do nothing.
    const sorted = view(["Work"], "title-asc")
    expect(
      treeKey(sorted, focusOn("Gamma"), press("ArrowUp", { alt: true }))?.command,
    ).toBeUndefined()
  })

  test("clicks select one row, Ctrl toggles and Shift takes the range", () => {
    const rows = view().rows
    const one = clickSelect(rows, EMPTY_SELECTION, id("Work"), { shift: false, mod: false })
    const range = clickSelect(rows, one, id("Delta"), { shift: true, mod: false })
    expect(names(range.selected)).toEqual(["Work", "Empty", "Delta"])
    const toggled = clickSelect(rows, range, id("Empty"), { shift: false, mod: true })
    expect(names(toggled.selected)).toEqual(["Work", "Delta"])
  })
})

describe("explorer drag and drop", () => {
  test("a folder takes drops in its middle half; a note splits in two", () => {
    expect(dropPlacement(tree.items.get(id("Work"))!, 0.1)).toBe("before")
    expect(dropPlacement(tree.items.get(id("Work"))!, 0.5)).toBe("inside")
    expect(dropPlacement(tree.items.get(id("Work"))!, 0.9)).toBe("after")
    expect(dropPlacement(tree.items.get(id("Alpha"))!, 0.4)).toBe("before")
  })

  test("drops into a folder, before and after a row, several items at once", () => {
    expect(dropPlan(view(), [id("Alpha"), id("Delta")], id("Empty"), "inside")).toEqual({
      ids: [id("Alpha"), id("Delta")],
      parentId: id("Empty"),
    })
    expect(dropPlan(view(), [id("Delta")], id("Work"), "before")).toEqual({
      ids: [id("Delta")],
      parentId: space,
      afterId: id("Alpha"),
    })
    expect(dropPlan(view(), [id("Alpha")], id("Gamma"), "after")).toEqual({
      ids: [id("Alpha")],
      parentId: id("Work"),
      afterId: id("Gamma"),
    })
  })

  test("refuses drops on itself, into itself or what is inside it, into a note, or in place", () => {
    expect(dropPlan(view(), [id("Work")], id("Work"), "inside")).toBeUndefined()
    expect(dropPlan(view(), [id("Work")], id("Sub"), "inside")).toBeUndefined()
    expect(dropPlan(view(), [id("Work")], id("Beta"), "after")).toBeUndefined()
    expect(dropPlan(view(), [id("Delta")], id("Alpha"), "inside")).toBeUndefined()
    expect(dropPlan(view(), [id("Beta")], id("Work"), "inside")).toBeUndefined()
    expect(dropPlan(view(), [id("Alpha")], id("Work"), "before")).toBeUndefined()
  })

  test("outside manual order, before and after drop into the target's folder", () => {
    expect(dropPlan(view([], "title-asc"), [id("Alpha")], id("Gamma"), "before")).toEqual({
      ids: [id("Alpha")],
      parentId: id("Work"),
    })
  })

  test("a closed folder opens after a hover, and the list scrolls near its edges", () => {
    const row = view().rows.find((candidate) => candidate.item.id === id("Work"))!
    const first = hoverStep(null, row, "inside", 0)
    expect(first.expand).toBeUndefined()
    expect(hoverStep(first.hover, row, "inside", HOVER_EXPAND_MS - 1).expand).toBeUndefined()
    expect(hoverStep(first.hover, row, "inside", HOVER_EXPAND_MS).expand).toBe(id("Work"))
    expect(hoverStep(first.hover, row, "before", HOVER_EXPAND_MS).hover).toBeNull()
    expect(autoScrollStep(100, 0, 500)).toBe(0)
    expect(autoScrollStep(0, 0, 500)).toBeLessThan(0)
    expect(autoScrollStep(499, 0, 500)).toBeGreaterThan(0)
    expect(autoScrollStep(2, 0, 500)).toBeLessThan(autoScrollStep(20, 0, 500))
  })
})

describe("open folders", () => {
  test("open, reveal, collapse all and prune per project", () => {
    let state = setExpandedIn({}, "space", id("Work"), true)
    state = setExpandedIn(state, "p1", id("Other"), true)
    expect(setExpandedIn(state, "space", id("Work"), true)).toBe(state)
    state = revealIn(state, "space", tree, id("Sub"))
    expect(state["space"]).toEqual([id("Work")])
    const deep = buildExplorerTree({
      folders: [...source.folders, folder("Deep", "Sub", "a0")],
      docs: [doc("Note", "Deep", "a0")],
    })
    expect(revealIn({}, "space", deep, id("Note"))["space"]).toEqual([
      id("Work"),
      id("Sub"),
      id("Deep"),
    ])
    expect(pruneIn({ space: [id("Work"), id("Gone")] }, "space", tree)["space"]).toEqual([
      id("Work"),
    ])
    const collapsed = collapseAllIn(state, "space")
    expect(collapsed["space"]).toBeUndefined()
    expect(collapsed["p1"]).toEqual([id("Other")])
  })

  test("a stored state keeps only lists of ids", () => {
    expect(parseExpanded('{"space":["a"],"bad":[1],"x":"y"}')).toEqual({ space: ["a"] })
    expect(parseExpanded("{")).toEqual({})
  })
})

describe("folder paths", () => {
  const hit = (title: string, folderPath: ReadonlyArray<string | null>): DocSwitchHit => ({
    docId: itemId(title),
    title,
    icon: null,
    projectId: null,
    projectSlug: null,
    match: "title",
    text: title,
    folderPath,
    updatedAt: new Date(0),
  })

  test("the quick switcher searches by path like Obsidian", () => {
    const query = parseSwitcherQuery("work/no")
    expect(query).toEqual({ text: "no", folders: ["work"] })
    const hits = [
      hit("Notes", ["Work", "2026"]),
      hit("Notes", ["Home"]),
      hit("Now", [null, "Work"]),
    ]
    expect(filterSwitcherHits(query, hits).map((found) => found.folderPath)).toEqual([
      ["Work", "2026"],
      [null, "Work"],
    ])
    expect(filterSwitcherHits(parseSwitcherQuery("2026/work/"), hits)).toEqual([])
    expect(filterSwitcherHits(parseSwitcherQuery("no"), hits)).toHaveLength(3)
  })

  test("breadcrumbs link the folders the reader sees", () => {
    const hidden = itemId<FolderId>("Hidden")
    const work = itemId<FolderId>("Work")
    expect(
      breadcrumbs(
        [
          { id: hidden, title: null },
          { id: work, title: "Work" },
        ],
        "OPS",
      ),
    ).toEqual([
      { id: hidden, label: "…", href: null },
      { id: work, label: "Work", href: `/p/OPS/docs?folder=${work}` },
    ])
  })

  test("tab titles add the folders that tell two same-named notes apart", () => {
    const titles = tabTitles([
      { id: "a", title: "Notes", path: ["Work", "2026"] },
      { id: "b", title: "notes", path: ["Home", "2026"] },
      { id: "c", title: "Plan", path: ["Work"] },
      { id: "d", title: "Notes", path: [] },
    ])
    expect(titles.get("a")).toEqual({ title: "Notes", folder: "Work/2026" })
    expect(titles.get("b")).toEqual({ title: "notes", folder: "Home/2026" })
    expect(titles.get("d")).toEqual({ title: "Notes", folder: "/" })
    expect(titles.get("c")).toEqual({ title: "Plan", folder: null })
  })
})
