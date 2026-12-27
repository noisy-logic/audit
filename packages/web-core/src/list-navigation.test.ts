import { describe, expect, test } from "bun:test"
import { createTypeahead, rangeFrom, stepRow, TYPEAHEAD_MS } from "./list-navigation.ts"

describe("stepping through rows", () => {
  test("arrows step, Home and End jump, and nothing goes past either end", () => {
    expect(stepRow("ArrowDown", 1, 3)).toBe(2)
    expect(stepRow("ArrowDown", 2, 3)).toBeUndefined()
    expect(stepRow("ArrowUp", 0, 3)).toBeUndefined()
    expect(stepRow("Home", 2, 3)).toBe(0)
    expect(stepRow("End", 0, 3)).toBe(2)
    expect(stepRow("End", 0, 0)).toBeUndefined()
    expect(stepRow("j", 0, 3)).toBeUndefined()
  })

  test("Shift extends from the anchor, or from where it starts when there is none", () => {
    const ids = ["a", "b", "c", "d"]
    expect(rangeFrom(ids, "c", 2, 0)).toEqual({ anchor: "c", selected: ["a", "b", "c"] })
    expect(rangeFrom(ids, null, 1, 3)).toEqual({ anchor: "b", selected: ["b", "c", "d"] })
    expect(rangeFrom(ids, "gone", 3, 2)).toEqual({ anchor: "d", selected: ["c", "d"] })
  })
})

describe("type to find", () => {
  const names = ["alpha", "beta", "bravo", "brief", "charlie"]

  test("the same letter again moves on to the next match and wraps round", () => {
    const find = createTypeahead()
    expect(find.find("b", 1000, names, 0)).toBe(1)
    expect(find.find("b", 1100, names, 1)).toBe(2)
    expect(find.find("b", 1200, names, 3)).toBe(1)
  })

  test("more letters refine the match; a pause starts again", () => {
    const find = createTypeahead()
    expect(find.find("b", 1000, names, 0)).toBe(1)
    expect(find.find("r", 1100, names, 1)).toBe(2)
    expect(find.find("i", 1200, names, 2)).toBe(3)
    expect(find.fresh(1200 + TYPEAHEAD_MS + 1)).toBe(true)
    expect(find.find("c", 1200 + TYPEAHEAD_MS + 1, names, 3)).toBe(4)
    expect(find.find("z", 1300 + TYPEAHEAD_MS, names, 0)).toBeUndefined()
  })
})
