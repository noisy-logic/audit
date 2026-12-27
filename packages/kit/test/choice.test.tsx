import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Checkbox, RadioGroup, SegmentedControl, Switch } from "../src/choice.tsx"
import { expectFocus, render } from "./dom.ts"

describe("Checkbox", () => {
  test("Space toggles it; an indeterminate box reads as mixed", async () => {
    const [checked, setChecked] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Checkbox label="Daily digest" checked={checked()} onChange={setChecked} />
        <Checkbox label="Some projects" indeterminate />
      </>
    ))
    await user.tab()
    expectFocus(screen.getByRole("checkbox", { name: "Daily digest" }))
    await user.keyboard(" ")
    expect(checked()).toBe(true)
    expect(
      (screen.getByRole("checkbox", { name: "Some projects" }) as HTMLInputElement).indeterminate,
    ).toBe(true)
  })
})

describe("RadioGroup", () => {
  test("one tab stop; arrow keys move and choose, skipping disabled options", async () => {
    const [value, setValue] = createSignal("a")
    const { screen, user } = render(() => (
      <RadioGroup
        label="Visibility"
        value={value()}
        onChange={setValue}
        options={[
          { value: "a", label: "Workspace" },
          { value: "b", label: "Members", disabled: true },
          { value: "c", label: "Only me" },
        ]}
      />
    ))
    await user.tab()
    expectFocus(screen.getByRole("radio", { name: "Workspace" }))
    await user.keyboard("{ArrowDown}")
    expect(value()).toBe("c")
    expectFocus(screen.getByRole("radio", { name: "Only me" }))
    expect(screen.getByRole("radiogroup", { name: "Visibility" })).toBeTruthy()
  })
})

describe("Switch", () => {
  test("Space turns it on; a hidden label still names it", async () => {
    const [on, setOn] = createSignal(false)
    const { screen, user } = render(() => (
      <Switch label="Email notifications" hideLabel checked={on()} onChange={setOn} />
    ))
    await user.tab()
    const control = screen.getByRole("switch", { name: "Email notifications" })
    expectFocus(control)
    await user.keyboard(" ")
    expect(on()).toBe(true)
    expect((control as HTMLInputElement).checked).toBe(true)
  })
})

describe("SegmentedControl", () => {
  test("arrow keys choose the next view; icon-only options keep their names", async () => {
    const [view, setView] = createSignal("board")
    const { screen, user } = render(() => (
      <SegmentedControl
        label="View"
        iconOnly
        value={view()}
        onChange={setView}
        options={[
          { value: "board", label: "Board" },
          { value: "list", label: "List" },
        ]}
      />
    ))
    await user.tab()
    expectFocus(screen.getByRole("radio", { name: "Board" }))
    await user.keyboard("{ArrowRight}")
    expect(view()).toBe("list")
  })
})
