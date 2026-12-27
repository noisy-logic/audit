import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { CommandPalette } from "../src/command.tsx"
import { expectFocus, render, settle } from "./dom.ts"

describe("CommandPalette", () => {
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
