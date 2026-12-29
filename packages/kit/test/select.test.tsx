import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Combobox, MultiSelect, Select } from "../src/select.tsx"
import { expectFocus, focused, render, settle } from "./dom.ts"

const statuses = [
  { value: "todo", label: "To do" },
  { value: "doing", label: "In progress" },
  { value: "blocked", label: "Blocked", disabled: true },
  { value: "done", label: "Done" },
]

describe("Select", () => {
  test("opens with the keyboard on the chosen option and picks with Enter", async () => {
    const [value, setValue] = createSignal("doing")
    const { screen, user } = render(() => (
      <Select label="Status" options={statuses} value={value()} onChange={setValue} />
    ))
    await user.tab()
    const trigger = screen.getByRole("button", { name: /Status/ })
    expectFocus(trigger)
    await user.keyboard("{Enter}")
    await settle()
    expect(screen.getByRole("listbox")).toBeTruthy()
    expect(focused()?.textContent).toBe("In progress")
    await user.keyboard("{ArrowDown}")
    expect(focused()?.textContent).toBe("Done")
    await user.keyboard("{Enter}")
    await settle()
    expect(value()).toBe("done")
    expect(screen.queryByRole("listbox")).toBeNull()
    expectFocus(trigger)
  })

  test("Escape closes the list and gives focus back to the trigger", async () => {
    const { screen, user } = render(() => <Select label="Status" options={statuses} />)
    const trigger = screen.getByRole("button", { name: /Status/ })
    trigger.focus()
    await user.keyboard("{Enter}")
    await settle()
    expect(screen.getByRole("listbox")).toBeTruthy()
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("listbox")).toBeNull()
    expectFocus(trigger)
  })

  test("an error marks the trigger invalid", () => {
    const { screen } = render(() => (
      <Select label="Project" options={statuses} error="Pick a project" />
    ))
    const trigger = screen.getByRole("button", { name: /Project/ })
    expect(trigger.hasAttribute("data-invalid")).toBe(true)
    expect(trigger.getAttribute("aria-invalid")).toBe("true")
    expect(screen.getByText("Pick a project")).toBeTruthy()
  })
})

describe("Combobox", () => {
  test("typing filters the options; Enter picks the highlighted one", async () => {
    const [value, setValue] = createSignal<string | undefined>()
    const { screen, user } = render(() => (
      <Combobox label="Assignee" options={statuses} value={value()} onChange={setValue} />
    ))
    const input = screen.getByRole("combobox", { name: "Assignee" })
    await user.click(input)
    await user.keyboard("do")
    await settle()
    const shown = screen.getAllByRole("option").map((option) => option.textContent)
    expect(shown).toEqual(["To do", "Done"])
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}")
    await settle()
    expect(value()).toBe("done")
  })
})

describe("MultiSelect", () => {
  test("chosen values are pills with remove buttons; Backspace in the empty input removes the last", async () => {
    const [value, setValue] = createSignal<Array<string>>(["todo", "done"])
    const { screen, user } = render(() => (
      <MultiSelect label="Reviewers" options={statuses} value={value()} onChange={setValue} />
    ))
    expect(screen.getByRole("button", { name: "Remove To do" })).toBeTruthy()
    await user.click(screen.getByRole("combobox", { name: "Reviewers" }))
    await user.keyboard("{Backspace}")
    expect(value()).toEqual(["todo"])
    await user.click(screen.getByRole("button", { name: "Remove To do" }))
    expect(value()).toEqual([])
  })

  test("Enter after typing takes the first match, and the button is not named after the placeholder", async () => {
    const [value, setValue] = createSignal<Array<string>>(["todo"])
    const { screen, user } = render(() => (
      <MultiSelect
        label="Reviewers"
        placeholder="Nobody"
        options={statuses}
        value={value()}
        onChange={setValue}
      />
    ))
    expect(screen.getByRole("button", { name: "Reviewers Show options" })).toBeTruthy()
    await user.click(screen.getByRole("combobox", { name: "Reviewers" }))
    await user.keyboard("don")
    await settle()
    await user.keyboard("{Enter}")
    await settle()
    expect(value()).toEqual(["todo", "done"])
  })

  test("a pick closes the list, the input keeps the focus, and ArrowDown opens it again", async () => {
    const [value, setValue] = createSignal<Array<string>>([])
    const { screen, user } = render(() => (
      <MultiSelect label="Reviewers" options={statuses} value={value()} onChange={setValue} />
    ))
    const input = screen.getByRole("combobox", { name: "Reviewers" })
    await user.click(input)
    await user.keyboard("{ArrowDown}")
    await settle()
    expect(screen.getByRole("listbox")).toBeTruthy()
    await user.keyboard("{Enter}")
    await settle()
    expect(value()).toEqual(["todo"])
    expect(screen.queryByRole("listbox")).toBeNull()
    expectFocus(input)
    await user.keyboard("{ArrowDown}")
    await settle()
    expect(screen.getByRole("listbox")).toBeTruthy()
  })
})

describe("Combobox", () => {
  test("focus arriving opens no list, so Escape is left to what holds it; a press opens it", async () => {
    const { screen, user } = render(() => (
      <Combobox label="Assignee" options={statuses} onChange={() => {}} />
    ))
    const input = screen.getByRole("combobox", { name: "Assignee" })
    await user.tab()
    expectFocus(input)
    await settle()
    expect(screen.queryByRole("listbox")).toBeNull()
    await user.keyboard("{ArrowDown}")
    await settle()
    expect(screen.getByRole("listbox")).toBeTruthy()
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("listbox")).toBeNull()
    await user.click(input)
    await settle()
    expect(screen.getByRole("listbox")).toBeTruthy()
  })
})

describe("Combobox with a value", () => {
  test("opening it lists every option, not only the chosen one", async () => {
    const { screen, user } = render(() => (
      <Combobox label="Assignee" options={statuses} value="doing" onChange={() => {}} />
    ))
    await user.click(screen.getByRole("combobox", { name: "Assignee" }))
    await user.keyboard("{ArrowDown}")
    await settle()
    expect(screen.getAllByRole("option").length).toBe(4)
  })
})
