import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { CommandPalette } from "../src/command.tsx"
import { expectFocus, render, settle } from "./dom.ts"

describe("CommandPalette", () => {
  test("a search that found more than it shows says so, in view and with the count", async () => {
    const { screen } = render(() => (
      <CommandPalette
        open
        onOpenChange={() => {}}
        label="Search"
        placeholder="Search"
        query="plan"
        onQueryChange={() => {}}
        filter={false}
        more
        groups={[{ label: "Results", items: [{ id: "a", label: "Plan A", onSelect: () => {} }] }]}
      />
    ))
    await settle()
    expect(screen.getByRole("status").textContent).toBe(
      "1 result. More were found than shown. Type more to narrow them down.",
    )
    expect(screen.getAllByText(/^More were found than shown/)).toHaveLength(1)
  })

  test("the input keeps focus; arrows move the active option, Enter runs it and closes", async () => {
    const [open, setOpen] = createSignal(true)
    const [query, setQuery] = createSignal("")
    const ran: Array<string> = []
    const { screen, user } = render(() => (
      <CommandPalette
        open={open()}
        onOpenChange={setOpen}
        label="Search"
        placeholder="Search or jump to…"
        query={query()}
        onQueryChange={setQuery}
        groups={[
          {
            label: "Recent",
            items: [{ id: "web", label: "Website relaunch", onSelect: () => ran.push("web") }],
          },
          {
            label: "Actions",
            items: [
              {
                id: "task",
                label: "Create task",
                keywords: ["new"],
                onSelect: () => ran.push("task"),
              },
              { id: "invite", label: "Invite people", onSelect: () => ran.push("invite") },
            ],
          },
        ]}
      />
    ))
    await settle()
    const input = screen.getByRole("combobox", { name: "Search" })
    expectFocus(input)
    const active = () =>
      document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent
    expect(active()).toContain("Website relaunch")
    await user.keyboard("{ArrowDown}")
    expect(active()).toContain("Create task")
    expect(screen.getByRole("option", { name: /Create task/ }).getAttribute("aria-selected")).toBe(
      "true",
    )
    await user.keyboard("{ArrowUp}{ArrowUp}")
    expect(active()).toContain("Invite people")
    await user.keyboard("new")
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Create task",
    ])
    await user.keyboard("{Enter}")
    await settle()
    expect(ran).toEqual(["task"])
    expect(open()).toBe(false)
  })
})
