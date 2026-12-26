import { describe, expect, test } from "bun:test"
import type { DocNode } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import { textStats } from "./doc-stats.ts"
import { matchesDocSearch, parseDocSearch } from "@audit/web-core/docs/search-query"
import { ancestorIds, buildTree, descendantCounts, sortTree } from "@audit/web-core/docs/tree"
import { DEFAULT_LAYOUT, parseLayout, toggleBookmarkIn } from "./workspace-layout.ts"

const doc = (id: string, parentId: string, title: string, updated: number): DocNode => ({
  id: id as DocId,
  parentId: parentId as EntityId,
  projectId: null,
  title,
  icon: null,
  position: id,
  restricted: false,
  reviewEveryDays: null,
  ownerUserId: null,
  verifiedAt: null,
  lastEditedAt: null,
  updatedAt: new Date(updated),
  version: 1,
  createdBy: null,
  dailyDate: null,
  personal: false,
  properties: {},
  aliases: [],
})

describe("status bar counts", () => {
  test("words with inner apostrophes and hyphens count once; ideographs count each", () => {
    expect(textStats("It's a well-known plan, 2 times.")).toEqual({ words: 6, characters: 32 })
    expect(textStats("会議 notes")).toEqual({ words: 3, characters: 8 })
    expect(textStats("")).toEqual({ words: 0, characters: 0 })
  })
})

describe("file tree order and counts", () => {
  const docs = [
    doc("a", "root", "Zeta", 1),
    doc("b", "root", "alpha", 3),
    doc("c", "a", "Child 10", 2),
    doc("d", "a", "Child 2", 4),
    doc("e", "c", "Grandchild", 5),
  ]

  test("sorts every level by title, naturally and ignoring case, or by last change", () => {
    const titles = (order: Parameters<typeof sortTree>[1]) =>
      sortTree(buildTree(docs), order).map((node) => [
        node.doc.title,
        node.children.map((child) => child.doc.title),
      ])
    expect(titles("title-asc")).toEqual([
      ["alpha", []],
      ["Zeta", ["Child 2", "Child 10"]],
    ])
    expect(titles("updated-desc")).toEqual([
      ["alpha", []],
      ["Zeta", ["Child 2", "Child 10"]],
    ])
    expect(titles("manual")[0]?.[0]).toBe("Zeta")
  })

  test("counts every doc below a folder and finds a doc's folders", () => {
    const counts = descendantCounts(buildTree(docs))
    expect(counts.get("a")).toBe(3)
    expect(counts.get("c")).toBe(1)
    expect(counts.has("b")).toBe(false)
    expect(ancestorIds(docs, "e" as DocId)).toEqual(["c", "a"])
  })
})

describe("workspace layout", () => {
  test("a stored layout keeps valid fields and defaults the rest", () => {
    const parsed = parseLayout(
      JSON.stringify({ leftOpen: false, leftSize: 90, rightView: "graph", treeSort: "nope" }),
    )
    expect(parsed.leftOpen).toBe(false)
    expect(parsed.leftSize).toBe(DEFAULT_LAYOUT.leftSize)
    expect(parsed.rightView).toBe("graph")
    expect(parsed.treeSort).toBe("manual")
    expect(parseLayout("{")).toEqual(DEFAULT_LAYOUT)
  })

  test("bookmarking twice removes the bookmark", () => {
    const mark = { id: "x" as DocId, projectKey: null, title: "X" }
    const once = toggleBookmarkIn(DEFAULT_LAYOUT, mark)
    expect(once.bookmarks).toEqual([mark])
    expect(toggleBookmarkIn(once, mark).bookmarks).toEqual([])
  })
})

describe("search operators", () => {
  test("file: and path: are split from the words, quoted or not", () => {
    expect(parseDocSearch('launch file:plan path:"Weekly notes" tag:ops')).toEqual({
      words: "launch tag:ops",
      file: ["plan"],
      path: ["weekly notes"],
    })
  })

  test("path: matches a folder above the doc; file: the doc's own title", () => {
    const docs = [doc("w", "root", "Weekly notes", 1), doc("n", "w", "Monday plan", 1)]
    const query = parseDocSearch('file:plan path:"weekly"')
    expect(matchesDocSearch(query, "n" as DocId, "Monday plan", docs)).toBe(true)
    expect(matchesDocSearch(query, "w" as DocId, "Weekly notes", docs)).toBe(false)
  })
})
