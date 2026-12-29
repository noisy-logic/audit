import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test"
import type { TaskMark } from "@audit/component-sdk/web"
import { writable } from "@audit/component-sdk/web"
import { registerTaskMarks, taskMarksOf, watchTaskMarks } from "./marks.ts"

/** Past the moment cards that came into view are gathered. */
const settle = () => vi.advanceTimersByTime(100)

/** A feature whose marks are kept in `marks`, recording each call and what is followed. */
const feature = (id: string) => {
  const calls: Array<ReadonlyArray<string>> = []
  const marks = writable<ReadonlyMap<string, TaskMark>>(new Map())
  let followed = 0
  return {
    calls,
    marks,
    followed: () => followed,
    entry: {
      id,
      marks: (taskIds: ReadonlyArray<string>) => {
        calls.push(taskIds)
        return {
          get: marks.get,
          subscribe: (listener: () => void) => {
            followed++
            const stop = marks.subscribe(listener)
            return () => {
              followed--
              stop()
            }
          },
        }
      },
    },
  }
}

const cards = (ids: ReadonlyArray<string>, heard: Array<string> = []) =>
  ids.map((id) => watchTaskMarks(id, () => heard.push(id)))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("task marks", () => {
  test("the cards drawn at once are asked in calls of at most 100, and only they", () => {
    const one = feature("one:a")
    const release = registerTaskMarks([one.entry])
    const ids = Array.from({ length: 150 }, (_, index) => `batch-${index}`)
    const gone = cards(ids)
    settle()
    expect(one.calls.map((call) => call.length)).toEqual([100, 50])
    expect(one.calls.flat()).toEqual(ids)
    // Drawn again while their answer is still followed: nothing is asked again.
    for (const stop of gone) stop()
    const again = cards(ids.slice(0, 10))
    settle()
    expect(one.calls).toHaveLength(2)
    for (const stop of again) stop()
    release()
    expect(one.followed()).toBe(0)
  })

  test("an answer whose cards all left the view is followed a while longer, then let go", () => {
    const one = feature("one:e")
    const release = registerTaskMarks([one.entry])
    const gone = cards(["far-1", "far-2"])
    settle()
    expect(one.followed()).toBe(1)
    for (const stop of gone) stop()
    vi.advanceTimersByTime(19_000)
    expect(one.followed()).toBe(1)
    vi.advanceTimersByTime(2_000)
    expect(one.followed()).toBe(0)
    // Back in view: asked again.
    const back = cards(["far-1"])
    settle()
    expect(one.calls).toEqual([["far-1", "far-2"], ["far-1"]])
    for (const stop of back) stop()
    release()
  })

  test("a change redraws only the cards whose marks changed", () => {
    const one = feature("one:b")
    const release = registerTaskMarks([one.entry])
    const heard: Array<string> = []
    const gone = cards(["x", "y"], heard)
    settle()
    one.marks.set(new Map([["x", { icon: "git-merge", label: "Merged", tone: "success" }]]))
    expect(heard).toEqual(["x"])
    expect(taskMarksOf("x")).toEqual([
      { icon: "git-merge", label: "Merged", tone: "success", source: "one:b" },
    ])
    // The same marks again, in new objects: nobody hears of it.
    one.marks.set(new Map([["x", { icon: "git-merge", label: "Merged", tone: "success" }]]))
    expect(heard).toEqual(["x"])
    for (const stop of gone) stop()
    release()
  })

  test("a feature added later asks for the cards already drawn; removed, its marks go", () => {
    const heard: Array<string> = []
    const gone = cards(["late"], heard)
    const one = feature("one:c")
    one.marks.set(new Map([["late", { icon: "pause", label: "Paused", tone: "warning" }]]))
    const release = registerTaskMarks([one.entry])
    settle()
    expect(one.calls).toEqual([["late"]])
    expect(taskMarksOf("late").map((mark) => mark.label)).toEqual(["Paused"])
    release()
    expect(taskMarksOf("late")).toEqual([])
    expect(heard).toEqual(["late", "late"])
    expect(one.followed()).toBe(0)
    for (const stop of gone) stop()
  })

  test("marks the app cannot draw are dropped; long labels are cut; tones default to neutral", () => {
    const one = feature("one:d")
    // What a component's own code may hand over, whatever its types said.
    const unchecked: ReadonlyArray<readonly [string, unknown]> = [
      ["a", { icon: "rocket", label: "Unknown icon" }],
      ["b", { icon: "link", label: "   " }],
      ["c", { icon: "link", label: "x".repeat(300), tone: "purple" }],
    ]
    one.marks.set(new Map(unchecked as ReadonlyArray<readonly [string, TaskMark]>))
    const release = registerTaskMarks([one.entry])
    const gone = cards(["a", "b", "c"])
    settle()
    expect(taskMarksOf("a")).toEqual([])
    expect(taskMarksOf("b")).toEqual([])
    expect(taskMarksOf("c")).toEqual([
      { icon: "link", label: "x".repeat(120), tone: "neutral", source: "one:d" },
    ])
    for (const stop of gone) stop()
    release()
  })

  test("a feature that fails to answer leaves the cards without its marks", () => {
    const release = registerTaskMarks([{ id: "broken:a", marks: () => undefined }])
    const gone = cards(["z"])
    settle()
    expect(taskMarksOf("z")).toEqual([])
    for (const stop of gone) stop()
    release()
  })
})
