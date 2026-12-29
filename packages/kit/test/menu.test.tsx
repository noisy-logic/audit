import { describe, expect, test } from "bun:test"
import { fireEvent } from "@testing-library/dom"
import { createSignal } from "solid-js"
import { Dialog } from "../src/dialog.tsx"
import { ContextMenu, Menu, type MenuEntry } from "../src/menu.tsx"
import { expectFocus, focused, render, settle } from "./dom.ts"

const setup = (extra: ReadonlyArray<MenuEntry> = []) => {
  const picked: Array<string> = []
  const [done, setDone] = createSignal(false)
  const entries = (): ReadonlyArray<MenuEntry> => [
    { label: "Edit", shortcut: "E", onSelect: () => picked.push("edit") },
    { label: "Archive", disabled: true, onSelect: () => picked.push("archive") },
    { type: "checkbox", label: "Show done", checked: done(), onChange: setDone },
    {
      type: "submenu",
      label: "Move to",
      entries: [{ label: "Platform", onSelect: () => picked.push("platform") }],
    },
    { type: "separator" },
    { label: "Delete", danger: true, onSelect: () => picked.push("delete") },
    ...extra,
  ]
  return { picked, done, entries }
}

describe("Menu", () => {
  test("opens from the keyboard on its first item, skips disabled items and runs the chosen one", async () => {
    const { picked, entries } = setup()
    const { screen, user } = render(() => (
      <Menu entries={entries()} trigger={(trigger) => <button {...trigger}>Actions</button>} />
    ))
    const trigger = screen.getByRole("button", { name: "Actions" })
    trigger.focus()
    await user.keyboard("{Enter}")
    await settle()
    expect(trigger.getAttribute("aria-expanded")).toBe("true")
    expect(focused()?.textContent).toContain("Edit")
    await user.keyboard("{ArrowDown}")
    expect(focused()?.textContent).toContain("Show done")
    await user.keyboard("{End}")
    expect(focused()?.textContent).toBe("Delete")
    await user.keyboard("{Enter}")
    await settle()
    expect(picked).toEqual(["delete"])
    expect(screen.queryByRole("menu")).toBeNull()
    expectFocus(trigger)
  })

  test("Escape closes it and gives focus back to the trigger", async () => {
    const { entries } = setup()
    const { screen, user } = render(() => (
      <Menu entries={entries()} trigger={(trigger) => <button {...trigger}>Actions</button>} />
    ))
    const trigger = screen.getByRole("button", { name: "Actions" })
    trigger.focus()
    await user.keyboard("{ArrowDown}")
    await settle()
    expect(screen.getByRole("menu")).toBeTruthy()
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("menu")).toBeNull()
    expectFocus(trigger)
  })

  test("check items toggle without closing; submenus open with the right arrow", async () => {
    const { done, picked, entries } = setup()
    const { screen, user } = render(() => (
      <Menu entries={entries()} trigger={(trigger) => <button {...trigger}>Actions</button>} />
    ))
    screen.getByRole("button", { name: "Actions" }).focus()
    await user.keyboard("{Enter}")
    await settle()
    await user.keyboard("{ArrowDown}{Enter}")
    await settle()
    expect(done()).toBe(true)
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Show done" }).getAttribute("aria-checked"),
    ).toBe("true")
    await user.keyboard("{ArrowDown}{ArrowRight}")
    await settle()
    expect(focused()?.textContent).toBe("Platform")
    await user.keyboard("{Enter}")
    await settle()
    expect(picked).toEqual(["platform"])
  })

  test("a context menu shows the same entries on its area", async () => {
    const { entries } = setup()
    const { screen } = render(() => (
      <ContextMenu entries={entries()}>
        <p>Task card</p>
      </ContextMenu>
    ))
    fireEvent.contextMenu(screen.getByText("Task card"), { clientX: 10, clientY: 10 })
    await settle()
    const labels = [...document.querySelectorAll("[role^=menuitem]")].map(
      (item) => item.textContent,
    )
    expect(labels).toEqual(["EditE", "Archive", "Show done", "Move to", "Delete"])
    expect(screen.getByRole("menuitem", { name: /Archive/ }).getAttribute("aria-disabled")).toBe(
      "true",
    )
  })
})

test("an entry that arrives above the focused one leaves the focus, and Enter, where they were", async () => {
  const run: Array<string> = []
  const entry = (label: string): MenuEntry => ({ label, onSelect: () => run.push(label) })
  const [entries, setEntries] = createSignal<ReadonlyArray<MenuEntry>>([
    entry("Open"),
    entry("Watch"),
    { type: "separator" },
    entry("Delete"),
  ])
  const { screen, user } = render(() => (
    <Menu entries={entries()} trigger={(props) => <button {...props}>Actions</button>} />
  ))
  await user.click(screen.getByRole("button", { name: "Actions" }))
  const remove = screen.getByRole("menuitem", { name: "Delete" })
  remove.focus()
  const open = screen.getByRole("menuitem", { name: "Open" })
  // A component's code arrives: its entries come before what removes; another changed its name.
  setEntries([
    entry("Open"),
    entry("Unwatch"),
    { type: "separator" },
    entry("Summarize"),
    { type: "separator" },
    entry("Delete"),
  ])
  await settle()
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Open",
    "Unwatch",
    "Summarize",
    "Delete",
  ])
  expect(document.activeElement).toBe(remove)
  expect(screen.getByRole("menuitem", { name: "Open" })).toBe(open)
  await user.keyboard("{Enter}")
  expect(run).toEqual(["Delete"])
})

test("a dialog opened from a context menu's entry gives focus back to the item right-clicked", async () => {
  const [open, setOpen] = createSignal(false)
  const { screen, user } = render(() => (
    <>
      <ContextMenu entries={[{ label: "Schedule an event", onSelect: () => setOpen(true) }]}>
        <div>
          <p>Plan the review</p>
          <button>Actions</button>
        </div>
      </ContextMenu>
      <Dialog open={open()} onOpenChange={setOpen} title="New event">
        <input aria-label="Title" />
      </Dialog>
    </>
  ))
  fireEvent.contextMenu(screen.getByText("Plan the review"), { clientX: 10, clientY: 10 })
  await settle()
  screen.getByRole("menuitem", { name: "Schedule an event" }).focus()
  await user.keyboard("{Enter}")
  await settle()
  expect(screen.getByRole("dialog", { name: "New event" })).toBeTruthy()
  await user.keyboard("{Escape}")
  await settle()
  expect(screen.queryByRole("dialog")).toBeNull()
  expectFocus(screen.getByRole("button", { name: "Actions" }))
})
