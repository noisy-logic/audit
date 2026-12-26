import { beforeAll, describe, expect, test } from "bun:test"
import { formatBytes, formatLongDay, formatShortDay } from "./format.ts"
import { i18n } from "./i18n.ts"

describe("formatBytes", () => {
  test("whole bytes use the B symbol, not the spelled-out unit", () => {
    expect(formatBytes("en", 0)).toBe("0 B")
    expect(formatBytes("en", 512)).toBe("512 B")
  })

  test("larger sizes use the locale's unit", () => {
    expect(formatBytes("en", 1536)).toBe("1.5 kB")
  })
})

describe("formatShortDay and formatLongDay", () => {
  const now = new Date("2025-03-10T12:00:00")
  beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))
  test("on a card, a day without a year is always the nearest one", () => {
    expect(formatShortDay(new Date("2025-01-15T00:00:00Z"), now)).toBe("Jan 15")
    expect(formatShortDay(new Date("2024-12-31T00:00:00Z"), now)).toBe("Dec 31")
    const december = new Date("2025-12-26T12:00:00")
    expect(formatShortDay(new Date("2026-01-30T00:00:00Z"), december)).toBe("Jan 30")
    // Last January, not the next one.
    expect(formatShortDay(new Date("2025-01-30T00:00:00Z"), december)).toBe("Jan 30, 2025")
  })

  test("written out, a day of another year always shows it, however near", () => {
    expect(formatLongDay(new Date("2025-08-30T00:00:00Z"), now)).toBe("August 30")
    expect(formatLongDay(new Date("2026-01-30T00:00:00Z"), new Date("2025-12-26T12:00:00"))).toBe(
      "January 30, 2026",
    )
  })

  test("the day is read in UTC, so it is the same day everywhere", () => {
    expect(formatShortDay(new Date("2025-03-01T00:00:00Z"), now)).toBe("Mar 1")
  })
})
