import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { card, todo } from "../../test/board-fixtures.ts"
import { dueWindow } from "@audit/domain/tasks/schema"
import { CLEARED_FILTERS, matchesTaskQuery, parseTaskSearch, withTaskSearch } from "./search.ts"

describe("due date filters applied in the browser", () => {
  // A browser west of UTC, where local midnight is hours after the stored UTC midnight.
  const zone = process.env.TZ
  beforeAll(() => {
    process.env.TZ = "America/Sao_Paulo"
  })
  afterAll(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  // As the task panel saves it: the due day at UTC midnight.
  const dueOn24 = card("Ship it", todo, "a", { dueAt: new Date("2026-12-24T00:00:00.000Z") })

  test("a task due on the 'due after' day is kept, as the server keeps it", () => {
    expect(matchesTaskQuery(dueOn24, { dueAfter: "2026-12-24" })).toBe(true)
    expect(matchesTaskQuery(dueOn24, { dueAfter: "2026-12-25" })).toBe(false)
  })

  test("'due before' a day leaves out tasks due that day", () => {
    expect(matchesTaskQuery(dueOn24, { dueBefore: "2026-12-25" })).toBe(true)
    expect(matchesTaskQuery(dueOn24, { dueBefore: "2026-12-24" })).toBe(false)
  })
})

test("a due preset stays a preset in the address and saved views, and is read on the day used", () => {
  expect(parseTaskSearch({ due: "week" })).toEqual({ due: "week" })
  expect(withTaskSearch({ due: "week" }, CLEARED_FILTERS)).toEqual({})
  expect(dueWindow("week", new Date("2026-12-26T15:00:00Z"))).toEqual({
    dueAfter: "2026-12-26",
    dueBefore: "2027-01-02",
  })
  expect(dueWindow("week", new Date("2027-01-05T01:00:00Z"))).toEqual({
    dueAfter: "2027-01-05",
    dueBefore: "2027-01-12",
  })
})
