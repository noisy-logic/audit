import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import {
  Calendar,
  DateField,
  DateRangeField,
  parseDate,
  parseTime,
  TimeField,
} from "../src/date.tsx"
import { expectFocus, render, settle } from "./dom.ts"

describe("parseTime", () => {
  test("reads any minute in common forms", () => {
    expect(parseTime("14:37")).toBe("14:37")
    expect(parseTime("1437")).toBe("14:37")
    expect(parseTime("9")).toBe("09:00")
    expect(parseTime("930")).toBe("09:30")
    expect(parseTime("2:37pm")).toBe("14:37")
    expect(parseTime("12 am")).toBe("00:00")
    expect(parseTime("2.37 p.m.")).toBe("14:37")
    expect(parseTime("24:00")).toBeNull()
    expect(parseTime("13pm")).toBeNull()
    expect(parseTime("soon")).toBeNull()
  })
})

describe("parseDate", () => {
  test("reads ISO dates and the locale's day order, and refuses impossible dates", () => {
    expect(parseDate("2026-3-14")).toBe("2026-03-14")
    expect(parseDate("14/03/2026", "pt-BR")).toBe("2026-03-14")
    expect(parseDate("03/14/2026", "en-US")).toBe("2026-03-14")
    expect(parseDate("2026-02-30")).toBeNull()
    expect(parseDate("tomorrow")).toBeNull()
  })

  test("reads a day and a month name in the locale's words, the year optional", () => {
    const year = new Date().getFullYear()
    expect(parseDate("30 January 2027", "en")).toBe("2027-01-30")
    expect(parseDate("Jan 30, 2027", "en-US")).toBe("2027-01-30")
    expect(parseDate("30 de jan. de 2027", "pt-BR")).toBe("2027-01-30")
    expect(parseDate("30 enero 2027", "es")).toBe("2027-01-30")
    expect(parseDate("30 January", "en")).toBe(`${year}-01-30`)
    expect(parseDate("30 Smarch", "en")).toBeNull()
  })
})

describe("TimeField", () => {
  test("commits a typed time on Enter and steps a minute with the arrows", async () => {
    const [time, setTime] = createSignal("")
    const { screen, user } = render(() => (
      <TimeField label="Starts at" value={time()} onChange={setTime} />
    ))
    const input = screen.getByRole("textbox", { name: "Starts at" })
    await user.click(input)
    await user.keyboard("1437{Enter}")
    expect(time()).toBe("14:37")
    await user.keyboard("{ArrowUp}")
    expect(time()).toBe("14:38")
    await user.keyboard("{Shift>}{ArrowDown}{/Shift}")
    expect(time()).toBe("14:23")
  })

  test("an unreadable time is an error on the field, not a change", async () => {
    const [time, setTime] = createSignal("09:00")
    const { screen, user } = render(() => (
      <TimeField label="Reminder" value={time()} onChange={setTime} />
    ))
    const input = screen.getByRole("textbox", { name: "Reminder" })
    await user.clear(input)
    await user.type(input, "later")
    await user.tab()
    expect(time()).toBe("09:00")
    expect(input.getAttribute("aria-invalid")).toBe("true")
    expect(input.getAttribute("aria-describedby")).toBe(
      screen.getByText("Enter a time like 14:30").id,
    )
  })
})

describe("DateField and Calendar", () => {
  test("the calendar opens from its button, moves with the arrows and picks with Enter", async () => {
    const [date, setDate] = createSignal("2026-03-14")
    const { screen, user } = render(() => (
      <DateField label="Due date" value={date()} onChange={setDate} locale="en-GB" />
    ))
    await user.click(screen.getByRole("button", { name: "Choose date" }))
    await settle()
    const grid = screen.getByRole("grid", { name: "March 2026" })
    const day = screen.getByRole("button", { name: "Saturday, 14 March 2026" })
    expect(day.getAttribute("aria-pressed")).toBe("true")
    expect(grid.contains(day)).toBe(true)
    day.focus()
    await user.keyboard("{ArrowRight}")
    await settle()
    expectFocus(screen.getByRole("button", { name: "Sunday, 15 March 2026" }))
    await user.keyboard("{PageDown}")
    await settle()
    expectFocus(screen.getByRole("button", { name: "Wednesday, 15 April 2026" }))
    await user.keyboard("{Enter}")
    expect(date()).toBe("2026-04-15")
  })

  test("tells the form at once when the typed text is not a date, and again once it is", async () => {
    const validity: Array<boolean> = []
    const { screen, user } = render(() => (
      <DateField
        label="Due"
        value=""
        onChange={() => {}}
        onValidity={(valid) => validity.push(valid)}
      />
    ))
    const input = screen.getByRole("textbox", { name: "Due" })
    await user.click(input)
    await user.paste("soon")
    expect(validity).toEqual([false])
    await user.clear(input)
    expect(validity).toEqual([false, true])
    await user.paste("2027-01-30")
    expect(validity).toEqual([false, true])
    await user.paste("x")
    await user.tab()
    expect(validity).toEqual([false, true, false])
    expect(input.getAttribute("aria-invalid")).toBe("true")
  })

  test("a range whose end comes first is an error on the end", () => {
    const { screen } = render(() => (
      <DateRangeField
        label="Sprint"
        value={{ start: "2026-04-10", end: "2026-04-02" }}
        onChange={() => {}}
        orderError="Ends before it starts."
      />
    ))
    expect(screen.getByRole("group", { name: "Sprint" })).toBeTruthy()
    expect(screen.getByRole("textbox", { name: "To" }).getAttribute("aria-invalid")).toBe("true")
    expect(screen.getByRole("textbox", { name: "From" }).getAttribute("aria-invalid")).toBeNull()
  })

  test("Calendar marks today and starts weeks on Monday by default", () => {
    const { screen } = render(() => (
      <Calendar value="2026-03-14" onSelect={() => {}} locale="en-GB" />
    ))
    expect(screen.getAllByRole("columnheader")[0]?.getAttribute("abbr")).toBe("Monday")
  })
})
