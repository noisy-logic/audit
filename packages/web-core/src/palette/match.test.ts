import { describe, expect, test } from "bun:test"
import {
  awaitsResults,
  exactFirst,
  matchesQuery,
  movesHighlight,
  openProjectFirst,
  preferredRow,
} from "./match.ts"

describe("palette matching", () => {
  test("the open project's hits come first, each part in the search's order", () => {
    const hits = [
      { id: 1, projectId: "fin" },
      { id: 2, projectId: "eng" },
      { id: 3, projectId: null },
      { id: 4, projectId: "eng" },
    ]
    expect(openProjectFirst(hits, "eng").map((hit) => hit.id)).toEqual([2, 4, 1, 3])
    expect(openProjectFirst(hits, undefined)).toBe(hits)
  })
  test("every word typed must start a word of the label or its keywords", () => {
    expect(matchesQuery(["My tasks", "assigned"], "ta")).toBe(true)
    expect(matchesQuery(["My tasks", "assigned"], "my ass")).toBe(true)
    expect(matchesQuery(["My tasks"], "asks")).toBe(false)
    expect(matchesQuery(["Docs"], "  ")).toBe(true)
  })

  test("a command named exactly wins over the first result; else the first result", () => {
    const commands = [
      { value: "action-inbox", label: "Inbox" },
      { value: "nav-docs", label: "Docs" },
    ]
    expect(preferredRow(" inbox ", commands, "hit-1")).toBe("action-inbox")
    expect(preferredRow("inb", commands, "hit-1")).toBe("hit-1")
    expect(preferredRow("", commands, undefined)).toBeUndefined()
  })

  test("Enter waits for results only while they are on their way and nothing was chosen", () => {
    const base = {
      query: "plan",
      searched: "plan",
      fetching: false,
      moved: false,
      preferred: "hit-1",
      hitPrefix: "hit-",
    }
    expect(awaitsResults(base)).toBe(false)
    expect(awaitsResults({ ...base, searched: "pla" })).toBe(true)
    expect(awaitsResults({ ...base, fetching: true })).toBe(true)
    expect(awaitsResults({ ...base, fetching: true, moved: true })).toBe(false)
    expect(awaitsResults({ ...base, fetching: true, preferred: "action-inbox" })).toBe(false)
    expect(awaitsResults({ ...base, query: " ", fetching: true })).toBe(false)
  })

  test("arrows, Home, End, pages and Ctrl with j k n p move the highlight", () => {
    expect(movesHighlight({ key: "ArrowDown", ctrlKey: false })).toBe(true)
    expect(movesHighlight({ key: "n", ctrlKey: true })).toBe(true)
    expect(movesHighlight({ key: "n", ctrlKey: false })).toBe(false)
    expect(movesHighlight({ key: "Enter", ctrlKey: false })).toBe(false)
  })
})

describe("an exact title", () => {
  const groups = [
    { label: "Go to", items: [{ label: "Projects" }] },
    {
      label: "Tasks",
      items: [{ label: "R3 plan Monday" }, { label: "R3 Plan" }, { label: "R3 plan Tuesday" }],
    },
    { label: "Docs", items: [{ label: "R3 Plán" }, { label: "R3 Plan notes" }] },
  ]

  test("comes first whatever its kind, case and accents aside; the groups keep their order", () => {
    expect(exactFirst(groups, "  r3 plan ", "Best match")).toEqual([
      { label: "Best match", items: [{ label: "R3 Plan" }, { label: "R3 Plán" }] },
      { label: "Go to", items: [{ label: "Projects" }] },
      { label: "Tasks", items: [{ label: "R3 plan Monday" }, { label: "R3 plan Tuesday" }] },
      { label: "Docs", items: [{ label: "R3 Plan notes" }] },
    ])
  })

  test("nothing named exactly, or nothing typed, leaves the groups as they are", () => {
    expect(exactFirst(groups, "R3 pl", "Best match")).toBe(groups)
    expect(exactFirst(groups, " ", "Best match")).toBe(groups)
  })
})
