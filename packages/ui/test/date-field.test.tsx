import "../../../apps/web/test/dom.ts"
import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import { cleanup, render, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
// Uses Lingui macros: loaded after dom.ts registers their mock.
const { DateField } = await import("../src/date-field.tsx")

const zone = process.env.TZ

afterEach(() => {
  cleanup()
  setSystemTime()
  process.env.TZ = zone
})

const page = () => within(document.body)

/** The day the open picker marks as today. */
const markedToday = async () => {
  await userEvent.click(page().getByRole("button", { name: "Choose a date" }))
  return document.querySelector('[aria-current="date"]')?.getAttribute("data-date")
}

describe("the date picker's today", () => {
  test("is the reader's day in their time zone", async () => {
    // 22:30 on 24 Dec in São Paulo is already the 25th in UTC.
    setSystemTime(new Date("2026-12-25T01:30:00Z"))
    render(<DateField value="" onValueChange={() => {}} today="2026-12-24" />)
    expect(await markedToday()).toBe("2026-12-24")
  })

  test("without one, is the browser's local day rather than the UTC day", async () => {
    process.env.TZ = "America/Sao_Paulo"
    setSystemTime(new Date("2026-12-25T01:30:00Z"))
    render(<DateField value="" onValueChange={() => {}} />)
    expect(await markedToday()).toBe("2026-12-24")
  })
})
