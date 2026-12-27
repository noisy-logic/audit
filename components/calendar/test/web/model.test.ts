import { describe, expect, test } from "bun:test"
import type { EventOccurrence } from "../../src/types.ts"
import {
  eventEntry,
  layoutDay,
  newEventStart,
  layoutSpans,
  stepAnchor,
  viewDays,
  type CalendarEntry,
} from "../../src/web/model.ts"

const occurrence = (fields: Partial<EventOccurrence>): EventOccurrence => ({
  eventId: "e1",
  calendarId: "c1",
  title: "Sync",
  occurrenceStart: new Date("2026-06-10T09:00:00Z"),
  startsAt: new Date("2026-06-10T09:00:00Z"),
  endsAt: new Date("2026-06-10T10:00:00Z"),
  allDay: false,
  timezone: "UTC",
  rrule: null,
  isOverride: false,
  location: "",
  description: null,
  attendees: [],
  reminders: [],
  version: 1,
  createdBy: null,
  links: [],
  ...fields,
})

const timed = (id: string, startMinute: number, endMinute: number): CalendarEntry => ({
  ...eventEntry(occurrence({}), "UTC", "#000"),
  id,
  startMinute,
  endMinute,
})

describe("eventEntry", () => {
  test("an event ending at midnight stays on its day, ending at 24:00", () => {
    const entry = eventEntry(
      occurrence({
        startsAt: new Date("2026-06-10T22:00:00Z"),
        endsAt: new Date("2026-06-11T00:00:00Z"),
      }),
      "UTC",
      "#000",
    )
    expect(entry.spansDays).toBe(false)
    expect(entry.endDate).toBe("2026-06-10")
    expect(entry.endMinute).toBe(24 * 60)
  })

  test("times are placed in the reader's zone, which can move the day", () => {
    const entry = eventEntry(
      occurrence({
        startsAt: new Date("2026-06-10T01:00:00Z"),
        endsAt: new Date("2026-06-10T02:00:00Z"),
      }),
      "America/Sao_Paulo",
      "#000",
    )
    expect(entry.startDate).toBe("2026-06-09")
    expect(entry.startMinute).toBe(22 * 60)
  })

  test("an all-day event's stored end is exclusive", () => {
    const entry = eventEntry(
      occurrence({
        allDay: true,
        startsAt: new Date("2026-06-10T00:00:00Z"),
        endsAt: new Date("2026-06-12T00:00:00Z"),
      }),
      "Asia/Tokyo",
      "#000",
    )
    expect([entry.startDate, entry.endDate]).toEqual(["2026-06-10", "2026-06-11"])
  })
})

describe("layoutDay", () => {
  test("overlapping events share the width; a later free one gets it all", () => {
    const placed = layoutDay([timed("a", 540, 600), timed("b", 570, 630), timed("c", 700, 760)])
    const by = Object.fromEntries(placed.map((item) => [item.entry.id, item]))
    expect([by["a"]?.column, by["a"]?.columns]).toEqual([0, 2])
    expect([by["b"]?.column, by["b"]?.columns]).toEqual([1, 2])
    expect([by["c"]?.column, by["c"]?.columns]).toEqual([0, 1])
  })

  test("a column freed in a cluster is reused", () => {
    const placed = layoutDay([timed("a", 540, 720), timed("b", 540, 600), timed("c", 600, 660)])
    const by = Object.fromEntries(placed.map((item) => [item.entry.id, item]))
    expect(by["c"]?.column).toBe(1)
    expect(by["c"]?.columns).toBe(2)
  })

  test("an event widens over the columns to its right that are free while it lasts", () => {
    // c, the longest, takes the first column; d comes after a and b and has their side to itself.
    const placed = layoutDay([
      timed("a", 540, 600),
      timed("b", 540, 600),
      timed("c", 540, 720),
      timed("d", 600, 660),
    ])
    const by = Object.fromEntries(placed.map((item) => [item.entry.id, item]))
    expect([by["a"]?.column, by["a"]?.span]).toEqual([1, 1])
    expect([by["c"]?.column, by["c"]?.span]).toEqual([0, 1])
    expect([by["d"]?.column, by["d"]?.span, by["d"]?.columns]).toEqual([1, 2, 3])
  })
})

describe("layoutSpans", () => {
  const week = [
    "2026-06-08",
    "2026-06-09",
    "2026-06-10",
    "2026-06-11",
    "2026-06-12",
    "2026-06-13",
    "2026-06-14",
  ]
  const span = (id: string, startDate: string, endDate: string): CalendarEntry => ({
    ...eventEntry(occurrence({ allDay: true }), "UTC", "#000"),
    id,
    startDate,
    endDate,
  })

  test("bars that overlap take different lanes; ones that do not share a lane", () => {
    const placed = layoutSpans(
      [
        span("a", "2026-06-08", "2026-06-10"),
        span("b", "2026-06-09", "2026-06-09"),
        span("c", "2026-06-11", "2026-06-12"),
      ],
      week,
    )
    const by = Object.fromEntries(placed.map((item) => [item.entry.id, item]))
    expect(by["a"]?.lane).toBe(0)
    expect(by["b"]?.lane).toBe(1)
    expect(by["c"]?.lane).toBe(0)
  })

  test("a bar is clipped to the row and says it goes on", () => {
    const [placed] = layoutSpans([span("a", "2026-06-05", "2026-06-16")], week)
    expect(placed).toMatchObject({
      column: 0,
      span: 7,
      continuesBefore: true,
      continuesAfter: true,
    })
  })
})

describe("views", () => {
  test("the month grid starts on the Monday before the 1st and shows only the weeks holding its days", () => {
    expect(viewDays("month", "2026-07-20")).toEqual({ first: "2026-06-29", count: 35 })
    // February 2027 starts on a Monday and ends on a Sunday: four weeks.
    expect(viewDays("month", "2027-02-10")).toEqual({ first: "2027-02-01", count: 28 })
    // August 2026 starts on a Saturday and ends on a Monday: six weeks.
    expect(viewDays("month", "2026-08-31")).toEqual({ first: "2026-07-27", count: 42 })
  })

  test("stepping a month from the 31st lands in the next month", () => {
    expect(stepAnchor("month", "2026-01-31", 1)).toBe("2026-02-01")
  })
})

describe("newEventStart", () => {
  const now = Date.parse("2026-06-10T14:07:30Z")
  test("today starts at the next half hour in the viewer's zone", () => {
    expect(newEventStart("2026-06-10", now, "UTC").toISOString()).toBe("2026-06-10T14:30:00.000Z")
    // 19:37 in Kathmandu (+05:45) rounds to 20:00 there, not to a UTC half hour.
    expect(newEventStart("2026-06-10", now, "Asia/Kathmandu").toISOString()).toBe(
      "2026-06-10T14:15:00.000Z",
    )
  })
  test("another day in view starts at 9:00 on that day", () => {
    expect(newEventStart("2026-06-12", now, "America/Sao_Paulo").toISOString()).toBe(
      "2026-06-12T12:00:00.000Z",
    )
  })
})
