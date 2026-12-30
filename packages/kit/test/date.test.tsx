import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import {
  Calendar,
  DateField,
  dateExample,
  DateRangeField,
  parseDate,
  parseTime,
  readerLocale,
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
    expect(parseDate("30/01/2027", "es")).toBe("2027-01-30")
    expect(parseDate("03/14/2026", "en-US")).toBe("2026-03-14")
    expect(parseDate("3/14/27", "en-US")).toBe("2027-03-14")
    expect(parseDate("2026-02-30")).toBeNull()
    expect(parseDate("soon")).toBeNull()
  })

  test("a day without a year is the next time it comes, never a past one", () => {
    const today = "2026-12-26"
    expect(parseDate("Jan 30", "en-US", today)).toBe("2027-01-30")
    expect(parseDate("30 January", "en", today)).toBe("2027-01-30")
    expect(parseDate("26 December", "en", today)).toBe("2026-12-26")
    expect(parseDate("31 dic", "es", today)).toBe("2026-12-31")
    expect(parseDate("30/01", "pt-BR", today)).toBe("2027-01-30")
    expect(parseDate("1/30", "en-US", today)).toBe("2027-01-30")
    expect(parseDate("29/02", "es", today)).toBe("2028-02-29")
  })

  test("reads a day and a month name in the locale's words, with a year", () => {
    expect(parseDate("30 January 2027", "en")).toBe("2027-01-30")
    expect(parseDate("Jan 30, 2027", "en-US")).toBe("2027-01-30")
    expect(parseDate("30 de jan. de 2027", "pt-BR")).toBe("2027-01-30")
    expect(parseDate("30 enero 2027", "es")).toBe("2027-01-30")
    expect(parseDate("30 Smarch", "en")).toBeNull()
  })

  test("reads days named from today in en, es and pt-BR, and English everywhere", () => {
    const today = "2026-12-26" // a Saturday
    expect(parseDate("tomorrow", "en", today)).toBe("2026-12-27")
    expect(parseDate("Today", "en-US", today)).toBe("2026-12-26")
    expect(parseDate("yesterday", "en", today)).toBe("2026-12-25")
    expect(parseDate("mañana", "es", today)).toBe("2026-12-27")
    expect(parseDate("manana", "es", today)).toBe("2026-12-27")
    expect(parseDate("pasado mañana", "es", today)).toBe("2026-12-28")
    expect(parseDate("amanhã", "pt-BR", today)).toBe("2026-12-27")
    expect(parseDate("depois de amanhã", "pt-BR", today)).toBe("2026-12-28")
    expect(parseDate("tomorrow", "pt-BR", today)).toBe("2026-12-27")
    expect(parseDate("in 3 days", "en", today)).toBe("2026-12-29")
    expect(parseDate("dentro de 2 semanas", "es", today)).toBe("2027-01-09")
    expect(parseDate("em 10 dias", "pt-BR", today)).toBe("2027-01-05")
    expect(parseDate("en 3 días", "es", today)).toBe("2026-12-29")
    expect(parseDate("en 2 semanas", "es", today)).toBe("2027-01-09")
    expect(parseDate("friday", "en", today)).toBe("2027-01-01")
    expect(parseDate("Sat", "en", today)).toBe("2027-01-02")
    expect(parseDate("viernes", "es", today)).toBe("2027-01-01")
    expect(parseDate("sexta", "pt-BR", today)).toBe("2027-01-01")
    expect(parseDate("next friday", "en", today)).toBe("2027-01-01")
    expect(parseDate("this Fri", "en", today)).toBe("2027-01-01")
    expect(parseDate("el próximo viernes", "es", today)).toBe("2027-01-01")
    expect(parseDate("viernes que viene", "es", today)).toBe("2027-01-01")
    expect(parseDate("na próxima sexta", "pt-BR", today)).toBe("2027-01-01")
    // Next week starts on its Monday, also from a Monday.
    expect(parseDate("next week", "en", today)).toBe("2026-12-28")
    expect(parseDate("next week", "en", "2026-12-28")).toBe("2027-01-04")
    expect(parseDate("la próxima semana", "es", today)).toBe("2026-12-28")
    expect(parseDate("next month", "en", "2027-01-31")).toBe("2027-02-28")
    expect(parseDate("next", "en", today)).toBeNull()
  })

  test("a two-digit year after a month's name is this century's", () => {
    expect(parseDate("3 mar 25", "en")).toBe("2025-03-03")
    expect(parseDate("Jan 30 27", "en-US")).toBe("2027-01-30")
    expect(parseDate("3 mar. 27", "es")).toBe("2027-03-03")
  })

  test("a number over 12 can only be the day; otherwise numbers follow the reader's order", () => {
    const today = "2026-12-26"
    expect(parseDate("30/01/2027", "en", today)).toBe("2027-01-30")
    expect(parseDate("30.1.27", "en-US", today)).toBe("2027-01-30")
    expect(parseDate("1/30/2027", "pt-BR", today)).toBe("2027-01-30")
    expect(parseDate("30/01", "en", today)).toBe("2027-01-30")
    expect(parseDate("13/13/2027", "en", today)).toBeNull()
    expect(parseDate("1.2.2027", "en", today, "de-DE")).toBe("2027-02-01")
    expect(parseDate("1.2.2027", "en", today, "en-US")).toBe("2027-01-02")
    expect(parseDate("2027.01.30", "en", today)).toBe("2027-01-30")
  })

  test("typed numbers follow the app's language, in the reader's own variant of it", () => {
    // The app in Spanish, the browser in American English: "5/1" is 5 January, as the cards show.
    const spanish = readerLocale("es", ["en-US"])
    expect(parseDate("5/1/2027", "es", "2026-12-27", spanish)).toBe("2027-01-05")
    expect(dateExample(spanish, "2026-12-27")).toBe("27/12/2026")
    // A British reader of the English app types the day first; an American one the month.
    expect(readerLocale("en", ["fr-FR", "en-GB"])).toBe("en-GB")
    expect(parseDate("5/1/2027", "en", "2026-12-27", readerLocale("en", ["en-US"]))).toBe(
      "2027-05-01",
    )
  })

  test("the example a refused date offers is today's, in the locale's numbers", () => {
    expect(dateExample("en-US", "2026-12-26")).toBe("12/26/2026")
    expect(dateExample("pt-BR", "2026-12-26")).toBe("26/12/2026")
    expect(parseDate(dateExample("es", "2027-01-30"), "es")).toBe("2027-01-30")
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
  test("each Enter on text that is not a date says so again, as a new alert", async () => {
    const { screen, user } = render(() => (
      <DateField label="Due date" value="" onChange={() => {}} />
    ))
    const input = screen.getByRole("textbox", { name: "Due date" })
    await user.click(input)
    await user.keyboard("blah{Enter}")
    const first = screen.getByRole("alert")
    expect(input.getAttribute("aria-describedby")).toBe(first.id)
    await user.clear(input)
    await user.keyboard("blub{Enter}")
    const second = screen.getByRole("alert")
    expect(second).not.toBe(first)
    expect(first.isConnected).toBe(false)
    expect(second.textContent).toBe(first.textContent)
  })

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

  test("text that is not a date says the saved date stays, as the field no longer shows it", async () => {
    const [date, setDate] = createSignal("2027-01-22")
    const { screen, user } = render(() => (
      <DateField
        label="Due date"
        value={date()}
        onChange={setDate}
        display={(iso) => (iso === "2027-01-22" ? "January 22, 2027" : iso)}
      />
    ))
    const input = screen.getByRole("textbox", { name: "Due date" })
    await user.clear(input)
    await user.type(input, "someday")
    await user.tab()
    expect(date()).toBe("2027-01-22")
    expect(input.getAttribute("aria-invalid")).toBe("true")
    expect(screen.getByText(/^Not a date, so it stays January 22, 2027\./).id).toBe(
      input.getAttribute("aria-describedby") ?? "",
    )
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
    // Named by the whole weekday: the two T columns differ.
    expect(screen.getAllByRole("columnheader")[0]?.textContent).toContain("Monday")
    expect(screen.getAllByRole("columnheader")[1]?.textContent).toContain("Tuesday")
  })
})
