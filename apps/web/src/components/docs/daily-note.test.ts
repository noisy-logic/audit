import "../../../test/dom.ts"
import { describe, expect, test } from "bun:test"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { dueOn } = await import("./daily-note.tsx")

describe("tasks due on a daily note's day", () => {
  // Due dates are days, stored as their UTC midnight.
  const tasks = [
    { id: "a", dueAt: new Date("2026-11-29T00:00:00Z") },
    { id: "b", dueAt: new Date("2026-11-30T00:00:00Z") },
    { id: "c", dueAt: null },
  ]

  test("are the ones whose due day is that day, wherever the person is", () => {
    expect(dueOn(tasks, "2026-11-29").map((task) => task.id)).toEqual(["a"])
    expect(dueOn(tasks, "2026-11-30").map((task) => task.id)).toEqual(["b"])
  })
})
