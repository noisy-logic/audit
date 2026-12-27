import { describe, expect, test } from "bun:test"
import { buildRrule, defaultRecurrence, retargetRecurrence } from "../../src/web/dates.ts"

describe("the repeat rule of a new event", () => {
  test("a weekly series starts on the event's own day after the start date changes", () => {
    // Opened on Thursday 2026-12-24, then moved to Tuesday the 29th and made weekly.
    const opened = defaultRecurrence("2026-12-24")
    const moved = retargetRecurrence(opened, "2026-12-24", "2026-12-29")
    const weekly = { ...moved, freq: "weekly" as const }
    expect(buildRrule(weekly, "UTC", "2026-12-29")).toBe("FREQ=WEEKLY;BYDAY=TU")
    expect(moved.until).toBe("2026-12-29")
  })

  test("days and an end date the person chose stay as they are", () => {
    const chosen = {
      ...defaultRecurrence("2026-12-24"),
      freq: "weekly" as const,
      weekdays: ["MO", "WE"] as const,
      end: "until" as const,
      until: "2027-03-01",
    }
    expect(retargetRecurrence(chosen, "2026-12-24", "2026-12-29")).toEqual(chosen)
  })

  test("a cleared date field changes nothing", () => {
    const opened = defaultRecurrence("2026-12-24")
    expect(retargetRecurrence(opened, "2026-12-24", "")).toBe(opened)
  })
})
