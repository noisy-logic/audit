import { describe, expect, test } from "bun:test"
import { openingReads } from "../../src/web/opening.ts"
import { parseCalendarSearch } from "../../src/web/search.ts"

describe("parseCalendarSearch", () => {
  test("accepts an event id", () => {
    expect(parseCalendarSearch({ event: "evt_123" })).toEqual({ event: "evt_123" })
  })

  test("keeps the existing new-event param", () => {
    expect(parseCalendarSearch({ new: "1700000000" })).toEqual({ new: "1700000000" })
  })

  test("accepts a well-formed date and drops anything else", () => {
    expect(parseCalendarSearch({ date: "2026-06-10" })).toEqual({ date: "2026-06-10" })
    expect(parseCalendarSearch({ date: "10/06/2026" })).toEqual({})
    expect(parseCalendarSearch({ date: 20260610 })).toEqual({})
  })

  test("accepts the four views and drops any other", () => {
    expect(parseCalendarSearch({ view: "agenda" })).toEqual({ view: "agenda" })
    expect(parseCalendarSearch({ view: "year" })).toEqual({})
  })

  test("keeps the calendar and the project its items and the old addresses open", () => {
    expect(parseCalendarSearch({ project: "ENG", calendar: "c1", event: "e1" })).toEqual({
      project: "ENG",
      calendar: "c1",
      event: "e1",
    })
    expect(parseCalendarSearch({ project: "", calendar: 7 })).toEqual({})
  })

  test("drops empty, non-string and unknown values", () => {
    expect(parseCalendarSearch({ event: "" })).toEqual({})
    expect(parseCalendarSearch({ event: 42 })).toEqual({})
    expect(parseCalendarSearch({ event: ["a", "b"] })).toEqual({})
    expect(parseCalendarSearch({ other: "x" })).toEqual({})
  })
})

describe("openingReads", () => {
  test("names the events and due tasks of the days the page opens on, as the page asks for them", () => {
    const range = new URLSearchParams({
      from: "2026-12-28T00:00:00.000Z",
      to: "2027-01-04T00:00:00.000Z",
    })
    expect(openingReads(new URLSearchParams("view=week&date=2026-12-30"), "UTC")).toEqual([
      `/events?${range}`,
      `/tasks?${range}`,
    ])
    // Days start at midnight where the reader is; due dates stay on UTC midnights.
    expect(
      openingReads(new URLSearchParams("view=day&date=2026-12-30"), "America/Sao_Paulo"),
    ).toEqual([
      `/events?${new URLSearchParams({ from: "2026-12-30T03:00:00.000Z", to: "2026-12-31T03:00:00.000Z" })}`,
      `/tasks?${new URLSearchParams({ from: "2026-12-30T00:00:00.000Z", to: "2026-12-31T00:00:00.000Z" })}`,
    ])
  })

  test("names nothing for a project's calendar, whose project comes from the calendars", () => {
    expect(openingReads(new URLSearchParams("project=engineering"), "UTC")).toEqual([])
  })
})
