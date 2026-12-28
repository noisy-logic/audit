import "../test/dom.ts"
import { afterEach, beforeAll, describe, expect, test } from "bun:test"
import { i18n } from "./i18n.ts"
import {
  addDays,
  dayStart,
  daysBetween,
  dueDay,
  formatDateTime,
  formatFullDateTime,
  formatLongDay,
  formatShortDay,
  formatTime,
  hourOf,
  keepProfileZone,
  setProfileZone,
  timeZone,
  today,
  zoneMismatch,
} from "./time.ts"

beforeAll(() => i18n.loadAndActivate({ locale: "en", messages: {} }))
afterEach(() => setProfileZone(null))

// 02:30 UTC on the 28th: still the 27th in Bahia (UTC−3), already midday in Tokyo (UTC+9).
const nearMidnight = new Date("2026-12-28T02:30:00Z")

describe("the profile's zone", () => {
  test("every time is written in it, not in the device's", () => {
    setProfileZone("America/Bahia")
    expect(timeZone()).toBe("America/Bahia")
    expect(formatTime(nearMidnight)).toBe("11:30 PM")
    expect(formatDateTime(nearMidnight)).toBe("Dec 27, 2026, 11:30 PM")
    expect(hourOf(nearMidnight)).toBe(23)
    setProfileZone("Asia/Tokyo")
    expect(formatTime(nearMidnight)).toBe("11:30 AM")
    expect(formatFullDateTime(nearMidnight)).toBe("Monday, December 28, 2026 at 11:30 AM")
  })

  test("today turns at the profile's midnight, on either side of UTC", () => {
    setProfileZone("America/Bahia")
    expect(today(nearMidnight)).toBe("2026-12-27")
    expect(today(new Date("2026-12-28T03:00:00Z"))).toBe("2026-12-28")
    setProfileZone("Asia/Tokyo")
    expect(today(nearMidnight)).toBe("2026-12-28")
    expect(today(new Date("2026-12-27T14:59:00Z"))).toBe("2026-12-27")
    expect(today(new Date("2026-12-27T15:00:00Z"))).toBe("2026-12-28")
  })

  test("a day begins at the zone's midnight, a change of clocks included", () => {
    expect(dayStart("2026-12-28", "America/Bahia").toISOString()).toBe("2026-12-28T03:00:00.000Z")
    expect(dayStart("2026-12-28", "Asia/Tokyo").toISOString()).toBe("2026-12-27T15:00:00.000Z")
    // New York moves its clocks at 2 AM on March 8: midnight is still standard time.
    expect(dayStart("2026-03-08", "America/New_York").toISOString()).toBe(
      "2026-03-08T05:00:00.000Z",
    )
    expect(dayStart("2026-03-09", "America/New_York").toISOString()).toBe(
      "2026-03-09T04:00:00.000Z",
    )
  })

  test("days are counted between calendar days, across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01")
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
    expect(daysBetween("2026-12-27", "2027-01-03")).toBe(7)
    expect(daysBetween("2026-12-28", "2026-12-27")).toBe(-1)
  })
})

describe("a due date", () => {
  const due = new Date("2026-12-28T00:00:00Z")

  test("is the same day for everyone, wherever they are", () => {
    for (const zone of ["America/Bahia", "Asia/Tokyo", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      setProfileZone(zone)
      expect(dueDay(due)).toBe("2026-12-28")
      expect(formatShortDay(due, nearMidnight)).toBe("Dec 28")
      expect(formatLongDay(due, nearMidnight)).toBe("December 28")
    }
  })

  test("on a card, a day without a year is always the nearest one", () => {
    const now = new Date("2025-03-10T12:00:00Z")
    expect(formatShortDay(new Date("2025-01-15T00:00:00Z"), now)).toBe("Jan 15")
    expect(formatShortDay(new Date("2024-12-31T00:00:00Z"), now)).toBe("Dec 31")
    const december = new Date("2025-12-26T12:00:00Z")
    expect(formatShortDay(new Date("2026-01-30T00:00:00Z"), december)).toBe("Jan 30")
    expect(formatShortDay(new Date("2025-01-30T00:00:00Z"), december)).toBe("Jan 30, 2025")
  })

  test("written out, a day of another year shows it; the year is the profile's", () => {
    expect(formatLongDay(new Date("2026-01-30T00:00:00Z"), new Date("2025-12-26T12:00:00Z"))).toBe(
      "January 30, 2026",
    )
    // New Year's Eve at 22:00 in Bahia is already 2027 in UTC: the year is still 2026 there.
    setProfileZone("America/Bahia")
    expect(formatLongDay(new Date("2026-06-01T00:00:00Z"), new Date("2027-01-01T01:00:00Z"))).toBe(
      "June 1",
    )
  })
})

describe("the device's zone against the profile's", () => {
  test("is told only when they differ, and not again once kept on this device", () => {
    localStorage.clear()
    expect(zoneMismatch("UTC", "Etc/UTC")).toBe(false)
    expect(zoneMismatch("America/Bahia", "America/Fortaleza")).toBe(false)
    expect(zoneMismatch("UTC", "America/Bahia")).toBe(true)
    keepProfileZone("UTC", "America/Bahia")
    expect(zoneMismatch("UTC", "America/Bahia")).toBe(false)
    // A trip elsewhere asks again.
    expect(zoneMismatch("UTC", "Asia/Tokyo")).toBe(true)
  })
})
