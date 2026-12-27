import { describe, expect, test } from "bun:test"
import type { EntityId } from "@audit/domain/ids"
import type { SearchHit } from "@audit/domain/search/schema"
import { parseWikilinkQuery } from "../docs/wikilink-query.ts"
import { mentionTabStep, pickerKey, tagRows, wikilinkRows } from "./picker-rows.ts"

const hit = (id: string, type: string, title: string, url = "/"): SearchHit =>
  ({ entityId: id as EntityId, type, title, url, snippet: "" }) as unknown as SearchHit

describe("picker keys", () => {
  test("arrows wrap round the rows, Enter and Tab choose, and an empty list leaves keys alone", () => {
    expect(pickerKey("ArrowDown", 2, 3)).toEqual({ move: 0 })
    expect(pickerKey("ArrowUp", 0, 3)).toEqual({ move: 2 })
    expect(pickerKey("Tab", 1, 3)).toEqual({ choose: 1 })
    expect(pickerKey("Enter", 0, 0)).toBeNull()
    expect(pickerKey("a", 0, 3)).toBeNull()
  })

  test("Alt with an arrow steps through the mention tabs and wraps", () => {
    expect(mentionTabStep({ altKey: true, key: "ArrowLeft" }, "all")).toBe("events")
    expect(mentionTabStep({ altKey: false, key: "ArrowLeft" }, "all")).toBeNull()
  })
})

describe("[[ rows", () => {
  const base = {
    docId: "d0",
    docTitle: "Here",
    files: false,
    aliased: [],
    anchorTarget: undefined,
    anchors: [],
  }

  test("a title nobody has offers Create doc; an existing one does not; files only in embeds", () => {
    const rows = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("Plan"),
      hits: [hit("d1", "doc", "Planning"), hit("f1", "file", "plan.pdf")],
    })
    expect(rows.map((row) => (row.kind === "create" ? `+${row.title}` : row.label))).toEqual([
      "Planning",
      "+Plan",
    ])
    const exact = wikilinkRows({
      ...base,
      files: true,
      parsed: parseWikilinkQuery("plan"),
      hits: [hit("d1", "doc", "Plan"), hit("f1", "file", "plan.pdf")],
    })
    expect(exact.map((row) => row.kind)).toEqual(["target", "target"])
  })

  test("headings of the current doc come from its own anchors", () => {
    const rows = wikilinkRows({
      ...base,
      parsed: parseWikilinkQuery("#int"),
      hits: [],
      anchors: [
        { kind: "heading", anchorId: "intro", text: "Intro" },
        { kind: "block", anchorId: "b1", text: "Intro paragraph" },
      ] as never,
    })
    expect(rows).toEqual([
      {
        kind: "target",
        type: "heading",
        label: "Intro",
        item: { targetType: "doc", targetId: "d0", title: "Here", anchor: "intro", alias: null },
      },
    ])
  })
})

test("a new tag is offered after the ones in use", () => {
  expect(tagRows("plan", ["planning"])).toEqual([
    { path: "planning", isNew: false },
    { path: "plan", isNew: true },
  ])
  expect(tagRows("plan", ["plan"])).toEqual([{ path: "plan", isNew: false }])
})
