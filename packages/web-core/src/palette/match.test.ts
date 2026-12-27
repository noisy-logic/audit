import { describe, expect, test } from "bun:test"
import {
  awaitsResults,
  matchesQuery,
  movesHighlight,
  openProjectFirst,
  preferredRow,
  taskKeyQuery,
} from "./match.ts"

describe("palette matching", () => {
  test("a task written as its project's key and number is searched by its key", () => {
    const keys = ["ENG", "FIN"]
    expect(taskKeyQuery("eng 40", keys)).toBe("ENG-40")
    expect(taskKeyQuery(" Eng40 ", keys)).toBe("ENG-40")
    expect(taskKeyQuery("fin-7", keys)).toBe("FIN-7")
    expect(taskKeyQuery("ops 40", keys)).toBe("ops 40")
    expect(taskKeyQuery("eng retry", keys)).toBe("eng retry")
  })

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
