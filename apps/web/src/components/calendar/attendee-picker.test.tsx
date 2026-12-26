import "../../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, render } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import type { AttendeeOption } from "./attendee-picker.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { AttendeePicker } = await import("./attendee-picker.tsx")

afterEach(cleanup)

/** 200 people and a team: the size the old checkbox wall could not handle. */
const people: ReadonlyArray<AttendeeOption> = [
  ...Array.from({ length: 200 }, (_, index) => ({
    key: `user:${index}`,
    label: `Person ${String(index).padStart(3, "0")}`,
    detail: `person${index}@example.test`,
    team: false,
  })),
  { key: "team:design", label: "Design", detail: "Team", team: true },
]

function Picker({ initial = [] }: { readonly initial?: ReadonlyArray<string> }) {
  const [value, setValue] = useState<ReadonlyArray<string>>(initial)
  return (
    <>
      <AttendeePicker
        id="attendees"
        options={people}
        value={value}
        labelOf={() => "Former member"}
        responseOf={() => undefined}
        onChange={setValue}
      />
      <output data-testid="value">{value.join(",")}</output>
    </>
  )
}

describe("the attendee picker", () => {
  test("finds someone among 200 by typing and adds them with Enter", async () => {
    const user = userEvent.setup()
    const screen = render(<Picker />)
    const field = screen.getByRole("combobox")
    await user.click(field)
    // Only a page of matches is drawn at once.
    expect(screen.getAllByRole("option")).toHaveLength(50)
    await user.type(field, "person1@")
    const [only, ...rest] = screen.getAllByRole("option")
    expect(rest).toHaveLength(0)
    expect(only?.textContent).toContain("Person 001")
    await user.keyboard("{Enter}")
    expect(screen.getByTestId("value").textContent).toBe("user:1")
    expect(screen.getByRole("button", { name: "Remove Person 001" })).toBeTruthy()
    expect(field).toHaveProperty("value", "")
  })

  test("moves with the arrow keys, skips who is already invited and removes with Backspace", async () => {
    const user = userEvent.setup()
    const screen = render(<Picker initial={["user:0"]} />)
    const field = screen.getByRole("combobox")
    await user.click(field)
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
    // Person 000 is invited already, so the list starts at 001; two steps down is 003.
    expect(screen.getByTestId("value").textContent).toBe("user:0,user:3")
    await user.keyboard("{Backspace}")
    expect(screen.getByTestId("value").textContent).toBe("user:0")
  })

  test("Escape closes the list without reaching the dialog around it", async () => {
    const user = userEvent.setup()
    let escaped = false
    const screen = render(
      // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- stands in for the dialog
      <div onKeyDown={(event) => (escaped ||= event.key === "Escape")}>
        <Picker />
      </div>,
    )
    const field = screen.getByRole("combobox")
    await user.click(field)
    expect(field.getAttribute("aria-expanded")).toBe("true")
    await user.keyboard("{Escape}")
    expect(field.getAttribute("aria-expanded")).toBe("false")
    expect(escaped).toBe(false)
  })
})
