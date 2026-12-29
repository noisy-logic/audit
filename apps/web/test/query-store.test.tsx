/**
 * What a `useQuery` store holds: a copy of the cache's data that the store may mark, which keeps
 * the rows that did not change across refetches.
 */
import { describe, expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { copyForStore } from "../src/lib/query-store.ts"

const due = new Date("2026-12-28T12:00:00Z")
const first = { id: "a", title: "Write the plan", due }
const second = { id: "b", title: "Ship it", due }

describe("copyForStore", () => {
  test("a store reading the copy leaves the cache's objects as they were", () => {
    const cached = { rows: [first, second] }
    const [state] = createStore({ data: copyForStore(undefined, cached) as typeof cached })
    const titles = createRoot((dispose) => {
      const read = state.data.rows.map((row) => row.title)
      dispose()
      return read
    })
    expect(titles).toEqual(["Write the plan", "Ship it"])
    expect(Object.getOwnPropertySymbols(cached)).toEqual([])
    expect(Object.getOwnPropertySymbols(first)).toEqual([])
    expect(Object.getOwnPropertySymbols(cached.rows)).toEqual([])
  })

  test("a refetch keeps the copy of every row it kept, wherever the row moved", () => {
    const before = { rows: [first, second] }
    const shown = copyForStore(undefined, before) as typeof before
    expect(copyForStore(shown, before)).toBe(shown)
    const third = { id: "c", title: "Tell the team", due }
    const after = copyForStore(shown, { rows: [second, third] }) as typeof before
    expect(after).not.toBe(shown)
    expect(after.rows[0]).toBe(shown.rows[1])
    expect(after.rows[1]).toEqual(third)
    expect(after.rows[1]).not.toBe(third)
    // Not wrapped by a store, so not copied: a date is the cache's own.
    expect(after.rows[1]?.due).toBe(due)
  })
})
