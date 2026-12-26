import { describe, expect, test } from "bun:test"
import type { DocId } from "@audit/domain/ids"
import { doc, folder, itemId } from "../../test/doc-tree-fixtures.ts"
import { textStats } from "./stats.ts"
import { matchesDocSearch, parseDocSearch } from "./search-query.ts"
import { buildExplorerTree } from "./tree.ts"
import { DEFAULT_LAYOUT, parseLayout, toggleBookmarkIn } from "./workspace-layout.ts"

describe("status bar counts", () => {
  test("words with inner apostrophes and hyphens count once; ideographs count each", () => {
    expect(textStats("It's a well-known plan, 2 times.")).toEqual({ words: 6, characters: 32 })
    expect(textStats("会議 notes")).toEqual({ words: 3, characters: 8 })
    expect(textStats("")).toEqual({ words: 0, characters: 0 })
  })
})

describe("workspace layout", () => {
  test("a stored layout keeps valid fields and defaults the rest", () => {
    const parsed = parseLayout(
      JSON.stringify({ leftOpen: false, leftSize: 90, rightView: "outline", treeSort: "nope" }),
    )
    expect(parsed.leftOpen).toBe(false)
    expect(parsed.leftSize).toBe(DEFAULT_LAYOUT.leftSize)
    expect(parsed.rightView).toBe("outline")
    expect(parsed.treeSort).toBe("manual")
    expect(parseLayout("{")).toEqual(DEFAULT_LAYOUT)
  })

  test("bookmarking twice removes the bookmark", () => {
    const mark = { id: "x" as DocId, projectSlug: null, title: "X" }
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
    const tree = buildExplorerTree({
      folders: [folder("Weekly notes", null, "a0")],
      docs: [doc("Monday plan", "Weekly notes", "a0"), doc("Weekly", null, "a1")],
    })
    const query = parseDocSearch('file:plan path:"weekly"')
    expect(matchesDocSearch(query, itemId<DocId>("Monday plan"), "Monday plan", tree)).toBe(true)
    expect(matchesDocSearch(query, itemId<DocId>("Weekly"), "Weekly plan", tree)).toBe(false)
  })
})
