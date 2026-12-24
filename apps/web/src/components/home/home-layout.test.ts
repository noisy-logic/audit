import { describe, expect, test } from "bun:test"
import { splitSections } from "./home-layout.ts"

const section = (id: string, state: "pending" | "error" | "rows" | "empty") => ({
  id,
  query: { isPending: state === "pending", isError: state === "error" },
  rows: state === "rows" ? [1] : [],
})

const ids = (list: ReadonlyArray<{ readonly id: string }>) => list.map((item) => item.id)

describe("splitSections", () => {
  test("loading sections take the shape they had when Home last loaded", () => {
    const { cards, lines } = splitSections(
      [section("due", "pending"), section("schedule", "pending"), section("unread", "pending")],
      { due: true, schedule: true, unread: false },
    )
    expect(ids(cards)).toEqual(["due", "schedule"])
    expect(ids(lines)).toEqual(["unread"])
  })

  test("a loading section never seen before is a card; loaded ones follow their rows", () => {
    const { cards, lines } = splitSections(
      [section("due", "pending"), section("schedule", "empty"), section("unread", "error")],
      { schedule: true },
    )
    expect(ids(cards)).toEqual(["due", "unread"])
    expect(ids(lines)).toEqual(["schedule"])
  })
})
