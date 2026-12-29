import { describe, expect, test } from "bun:test"
import {
  buildRrule,
  defaultRecurrence,
  fromWall,
  parseRecurrence,
  retargetRecurrence,
  toWall,
} from "../../src/web/dates.ts"

describe("wall clocks in a time zone", () => {
  test("a wall time becomes the instant of that zone and reads back the same", () => {
    const at = fromWall("2026-07-01", "09:30", "America/Sao_Paulo")
    expect(at?.toISOString()).toBe("2026-07-01T12:30:00.000Z")
    expect(toWall(at!, "America/Sao_Paulo")).toEqual({ date: "2026-07-01", time: "09:30" })
    expect(toWall(at!, "Asia/Tokyo")).toEqual({ date: "2026-07-01", time: "21:30" })
  })

  test("a time the clocks skip moves on by the gap; one they pass twice is the earlier", () => {
    // New York skips 02:00–03:00 on 2026-03-08 and passes 01:00–02:00 twice on 2026-11-01.
    expect(fromWall("2026-03-08", "02:30", "America/New_York")?.toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    )
    expect(fromWall("2026-11-01", "01:30", "America/New_York")?.toISOString()).toBe(
      "2026-11-01T05:30:00.000Z",
    )
  })

  test("a date, a time or a zone that does not exist gives nothing", () => {
    expect(fromWall("2026-02-30", "09:00", "UTC")).toBeUndefined()
    expect(fromWall("2026-02-03", "24:10", "UTC")).toBeUndefined()
    expect(fromWall("2026-02-03", "09:00", "Mars/Olympus")).toBeUndefined()
  })

  test("an UNTIL in UTC is read as the day it is in the event's zone, and written back", () => {
    const rule = parseRecurrence(
      "FREQ=DAILY;UNTIL=20260702T025959Z",
      "America/Sao_Paulo",
      "2026-06-01",
    )
    expect(rule.until).toBe("2026-07-01")
    expect(buildRrule(rule, "America/Sao_Paulo", "2026-06-01")).toBe(
      "FREQ=DAILY;UNTIL=20260702T025959Z",
    )
  })
})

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
