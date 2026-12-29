import { describe, expect, test } from "bun:test"
import { textStats } from "./stats.ts"
import { DEFAULT_LAYOUT, parseLayout } from "./workspace-layout.ts"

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
})
