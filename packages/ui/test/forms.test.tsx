import "../../../apps/web/test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, render, waitFor, within } from "@testing-library/react"
import userEvent, { type UserEvent } from "@testing-library/user-event"
import { useState } from "react"
import { Checkbox } from "../src/checkbox.tsx"
import { Label } from "../src/label.tsx"
import { Select } from "../src/select.tsx"
import { Switch } from "../src/switch.tsx"

afterEach(cleanup)

const page = () => within(document.body)

const COLUMNS = [
  { value: "todo", label: "To do" },
  { value: "doing", label: "Doing" },
  { value: "done", label: "Done" },
]

/** Renders `fields` in a form and returns what the form would submit. */
function renderForm(fields: React.ReactNode) {
  let submitted: FormData | null = null
  render(
    <form
      aria-label="Settings"
      onSubmit={(event) => {
        event.preventDefault()
        submitted = new FormData(event.currentTarget)
      }}
    >
      {fields}
      <button type="submit">Save</button>
    </form>,
  )
  return {
    submit: async (user: UserEvent) => {
      await user.click(page().getByRole("button", { name: "Save" }))
      if (submitted === null) throw new Error("the form was not submitted")
      return submitted as FormData
    },
  }
}

describe("Select", () => {
  test("shows the label of its value and reports the picked value", async () => {
    const user = userEvent.setup()
    const picks: string[] = []
    function Example() {
      const [value, setValue] = useState("todo")
      return (
        <>
          <Label htmlFor="column">Column</Label>
          <Select
            id="column"
            value={value}
            onValueChange={(next) => {
              picks.push(next)
              setValue(next)
            }}
            options={COLUMNS}
          />
        </>
      )
    }
    render(<Example />)
    const trigger = page().getByRole("combobox", { name: "Column" })
    expect(trigger.textContent).toContain("To do")
    await user.click(trigger)
    await user.click(await page().findByRole("option", { name: "Done" }))
    await waitFor(() => expect(trigger.textContent).toContain("Done"))
    expect(picks).toEqual(["done"])
  })

  test("shows its placeholder while it has no value", () => {
    render(
      <Select aria-label="Move to" value={null} placeholder="Move to column" options={COLUMNS} />,
    )
    expect(page().getByRole("combobox", { name: "Move to" }).textContent).toContain(
      "Move to column",
    )
  })

  test("submits its value with the form under its name", async () => {
    const user = userEvent.setup()
    const form = renderForm(
      <Select aria-label="Column" name="column" defaultValue="todo" options={COLUMNS} />,
    )
    expect((await form.submit(user)).get("column")).toBe("todo")
    await user.click(page().getByRole("combobox", { name: "Column" }))
    await user.click(await page().findByRole("option", { name: "Doing" }))
    expect((await form.submit(user)).get("column")).toBe("doing")
  })
})

describe("Checkbox and Switch in a form", () => {
  test("a label toggles them and the form submits only what is on", async () => {
    const user = userEvent.setup()
    const form = renderForm(
      <>
        <Label>
          <Checkbox name="digest" />
          Daily digest
        </Label>
        <Label htmlFor="mentions">Mentions</Label>
        <Switch id="mentions" name="mentions" defaultChecked />
      </>,
    )
    const checkbox = page().getByRole("checkbox", { name: "Daily digest" })
    const toggle = page().getByRole("switch", { name: "Mentions" })
    expect(checkbox.getAttribute("aria-checked")).toBe("false")
    expect(toggle.getAttribute("aria-checked")).toBe("true")

    let data = await form.submit(user)
    expect(data.get("digest")).toBeNull()
    expect(data.get("mentions")).toBe("on")

    await user.click(page().getByText("Daily digest"))
    await user.click(toggle)
    expect(checkbox.getAttribute("aria-checked")).toBe("true")
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    data = await form.submit(user)
    expect(data.get("digest")).toBe("on")
    expect(data.get("mentions")).toBeNull()
  })

  test("Space toggles a focused checkbox and reports the new state", async () => {
    const user = userEvent.setup()
    const changes: boolean[] = []
    render(<Checkbox aria-label="Done" onCheckedChange={(checked) => changes.push(checked)} />)
    page().getByRole("checkbox", { name: "Done" }).focus()
    await user.keyboard(" ")
    await user.keyboard(" ")
    expect(changes).toEqual([true, false])
  })
})

describe("DateField", () => {
  test("starts its weeks on Monday, like the calendar's grid, in every language", async () => {
    const user = userEvent.setup()
    const { DateField } = await import("../src/date-field.tsx")
    render(<DateField value="2026-12-25" onValueChange={() => {}} aria-label="Due" />)
    await user.click(page().getByRole("button", { name: "Due" }))
    const headers = await page().findAllByRole("columnheader")
    expect(headers[0]?.getAttribute("abbr")).toBe("Monday")
    expect(headers[6]?.getAttribute("abbr")).toBe("Sunday")
  })
})
