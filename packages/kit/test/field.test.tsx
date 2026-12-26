import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Field, Input, NumberField, SearchField, Textarea } from "../src/field.tsx"
import { expectFocus, render } from "./dom.ts"

describe("Field", () => {
  test("names its control and describes it with the help text", () => {
    const { screen } = render(() => (
      <Field label="Project name" help="Shown to everyone">
        <Input />
      </Field>
    ))
    const input = screen.getByRole("textbox", { name: "Project name" })
    expect(input.getAttribute("aria-describedby")).toBe(screen.getByText("Shown to everyone").id)
    expect(input.getAttribute("aria-invalid")).toBeNull()
  })

  test("an error replaces the help, marks the control invalid and describes it", () => {
    const { screen } = render(() => (
      <Field label="Slug" help="Lowercase" error="Use lowercase letters" required>
        <Textarea />
      </Field>
    ))
    const control = screen.getByRole("textbox", { name: /Slug/ })
    expect(control.getAttribute("aria-invalid")).toBe("true")
    expect(control.hasAttribute("required")).toBe(true)
    expect(control.getAttribute("aria-describedby")).toBe(
      screen.getByText("Use lowercase letters").id,
    )
    expect(screen.queryByText("Lowercase")).toBeNull()
  })
})

describe("NumberField", () => {
  test("arrow keys step within its limits", async () => {
    const [value, setValue] = createSignal(9)
    const { screen, user } = render(() => (
      <NumberField label="Seats" value={value()} onChange={setValue} min={1} max={10} />
    ))
    await user.click(screen.getByRole("spinbutton", { name: "Seats" }))
    await user.keyboard("{ArrowUp}")
    expect(value()).toBe(10)
    await user.keyboard("{ArrowUp}")
    expect(value()).toBe(10)
    await user.keyboard("{Home}")
    expect(value()).toBe(1)
    expect(screen.getByRole("button", { name: "Decrease" })).toBeTruthy()
  })
})

describe("SearchField", () => {
  test("Escape clears the text and keeps focus; the clear button appears only with text", async () => {
    const [value, setValue] = createSignal("")
    const { screen, user } = render(() => (
      <SearchField value={value()} onValueChange={setValue} placeholder="Search tasks" />
    ))
    const input = screen.getByRole("searchbox", { name: "Search tasks" })
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull()
    await user.click(input)
    await user.keyboard("invoices")
    expect(value()).toBe("invoices")
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy()
    await user.keyboard("{Escape}")
    expect(value()).toBe("")
    expectFocus(input)
  })

  test("the clear button empties the field and puts focus back in it", async () => {
    const [value, setValue] = createSignal("invoices")
    const { screen, user } = render(() => (
      <SearchField value={value()} onValueChange={setValue} placeholder="Search tasks" />
    ))
    const clear = screen.getByRole("button", { name: "Clear" })
    clear.focus()
    await user.keyboard("{Enter}")
    expect(value()).toBe("")
    expectFocus(screen.getByRole("searchbox", { name: "Search tasks" }))
  })
})
