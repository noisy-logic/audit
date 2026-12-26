import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, render, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
// Loaded after dom.ts registers the Lingui macro mock.
const { FilterBar, FilterOptions } = await import("./filter-bar.tsx")

afterEach(cleanup)

const page = () => within(document.body)
const PEOPLE = [
  { value: "u1", label: "Ana Souza" },
  { value: "u2", label: "Bruno Lima" },
  { value: "u3", label: "Ana Souza" },
]

function Example({ onSearch }: { readonly onSearch?: (value: string) => void }) {
  const [assignee, setAssignee] = useState<string>()
  const [text, setText] = useState("")
  return (
    <>
      <FilterBar
        label="Task filters"
        search={{
          label: "Search tasks",
          value: text,
          onChange: (value) => {
            setText(value)
            onSearch?.(value)
          },
        }}
        filters={[
          {
            id: "assignee",
            label: "Assignee",
            value: PEOPLE.find((person) => person.value === assignee)?.label,
            onClear: () => setAssignee(undefined),
            editor: (close) => (
              <FilterOptions
                label="Assignee"
                options={PEOPLE}
                value={assignee}
                onPick={(value) => {
                  setAssignee(value)
                  close()
                }}
              />
            ),
          },
          { id: "tag", label: "Tag", value: undefined, onClear: () => {}, editor: () => null },
        ]}
        onClear={() => {
          setAssignee(undefined)
          setText("")
        }}
      />
      <output>{assignee ?? "none"}</output>
    </>
  )
}

const output = () => document.querySelector("output")?.textContent

describe("FilterBar", () => {
  test("adds a filter with the keyboard alone and shows it as a chip", async () => {
    const user = userEvent.setup()
    render(<Example />)
    page().getByRole("button", { name: "Filter" }).focus()
    await user.keyboard("{Enter}")
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Filter by"),
    )
    await user.keyboard("assi{Enter}")
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Assignee"))
    await user.keyboard("bruno{Enter}")
    expect(output()).toBe("u2")
    expect(await page().findByRole("button", { name: /Assignee\s*Bruno Lima/ })).toBeTruthy()
  })

  test("two options with the same name stay apart", async () => {
    const user = userEvent.setup()
    render(<Example />)
    await user.click(page().getByRole("button", { name: "Filter" }))
    await user.click(await page().findByRole("option", { name: "Assignee" }))
    await user.click((await page().findAllByRole("option", { name: "Ana Souza" }))[1]!)
    expect(output()).toBe("u3")
  })

  test("removing a chip clears its filter and keeps focus in the bar", async () => {
    const user = userEvent.setup()
    render(<Example />)
    await user.click(page().getByRole("button", { name: "Filter" }))
    await user.click(await page().findByRole("option", { name: "Assignee" }))
    await user.click(await page().findByRole("option", { name: "Bruno Lima" }))
    await user.click(await page().findByRole("button", { name: "Remove filter: Assignee" }))
    expect(output()).toBe("none")
    expect(page().queryByRole("button", { name: "Clear filters" })).toBeNull()
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Task filters")
  })

  test("search reports once after typing stops, trimmed", async () => {
    const user = userEvent.setup()
    const seen: string[] = []
    render(<Example onSearch={(value) => seen.push(value)} />)
    await user.type(page().getByRole("searchbox", { name: "Search tasks" }), "plan a ")
    await waitFor(() => expect(seen).toEqual(["plan a"]))
  })
})
