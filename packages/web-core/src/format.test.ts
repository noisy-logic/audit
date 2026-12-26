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
  const now = new Date("2025-03-10T12:00:00Z")
  beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))
  test("a day within about six months has no year", () => {
    expect(formatShortDay(new Date("2025-01-15T00:00:00Z"), now)).toBe("Jan 15")
    expect(formatLongDay(new Date("2025-08-30T00:00:00Z"), now)).toBe("August 30")
  })

  test("a day further away, before or after, keeps its year", () => {
    expect(formatShortDay(new Date("2024-06-01T00:00:00Z"), now)).toBe("Jun 1, 2024")
    expect(formatShortDay(new Date("2025-12-24T00:00:00Z"), now)).toBe("Dec 24, 2025")
  })

  test("the day is read in UTC, so it is the same day everywhere", () => {
    expect(formatShortDay(new Date("2025-03-01T00:00:00Z"), now)).toBe("Mar 1")
  })
})
