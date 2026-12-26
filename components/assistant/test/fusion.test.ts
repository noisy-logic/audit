/**
 * Reciprocal rank fusion of search by meaning and by words: a passage both find beats one only
 * one of them ranks first; ties keep the order they were found in; one ranking alone keeps its
 * order.
 */
import { expect, test } from "bun:test"
import { fuse } from "../src/retrieval.ts"

const keys = (rankings: ReadonlyArray<ReadonlyArray<string>>) => fuse(rankings).map(([key]) => key)

test("a passage both rankings find beats one that only one ranks first", () => {
  expect(
    keys([
      ["meaning-only", "both"],
      ["words-only", "both"],
    ])[0],
  ).toBe("both")
  expect(fuse([["a"], ["a"]])).toEqual([["a", 2 / 61]])
})

test("one ranking alone keeps its order; an empty one changes nothing", () => {
  expect(keys([["a", "b", "c"], []])).toEqual(["a", "b", "c"])
  expect(keys([[], []])).toEqual([])
})

test("equal scores keep the order the passages were first found in", () => {
  expect(
    keys([
      ["a", "b"],
      ["b", "a"],
    ]),
  ).toEqual(["a", "b"])
  expect(keys([["x"], ["y"]])).toEqual(["x", "y"])
})
