import { describe, expect, test } from "bun:test"
import { within } from "@testing-library/dom"
import { Breadcrumbs } from "../src/page.tsx"
import { Popover } from "../src/popover.tsx"
import { Toaster, toast } from "../src/toast.tsx"
import { expectFocus, render, settle } from "./dom.ts"

describe("Popover", () => {
  test("opens from its trigger, closes on Escape and returns focus", async () => {
    const { screen, user } = render(() => (
      <Popover title="Share" trigger={(trigger) => <button {...trigger}>Share</button>}>
        <input aria-label="Email" />
      </Popover>
    ))
    const trigger = screen.getByRole("button", { name: "Share" })
    trigger.focus()
    await user.keyboard("{Enter}")
    await settle()
    expect(screen.getByRole("dialog", { name: "Share" })).toBeTruthy()
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog")).toBeNull()
    expectFocus(trigger)
  })
})

describe("Breadcrumbs", () => {
  test("the object is the current page; the switcher filters its siblings; the star is a toggle", async () => {
    let starred = false
    const { screen, user } = render(() => (
      <Breadcrumbs
        type={{ label: "Board", href: "#board" }}
        object="Website"
        siblings={[
          { id: "web", label: "Website", href: "#web" },
          { id: "api", label: "Platform", href: "#api" },
        ]}
        starred={false}
        onStarredChange={(next) => {
          starred = next
        }}
        starLabel="Star this board"
      />
    ))
    expect(screen.getByRole("navigation", { name: "Breadcrumbs" })).toBeTruthy()
    expect(screen.getByText("Website").getAttribute("aria-current")).toBe("page")
    await user.click(screen.getByRole("button", { name: "Star this board" }))
    expect(starred).toBe(true)
    await user.click(screen.getByRole("button", { name: "Switch Board" }))
    await settle()
    const switcher = within(screen.getByRole("dialog", { name: "Switch Board" }))
    expect(switcher.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Website",
      "Platform",
    ])
    await user.keyboard("plat")
    expect(switcher.getAllByRole("link").map((link) => link.textContent)).toEqual(["Platform"])
  })
})

describe("Toast", () => {
  test("appears in the labelled region with its action and a close button", async () => {
    let undone = false
    const { screen, user } = render(() => <Toaster />)
    toast({ title: "Task archived", action: { label: "Undo", onClick: () => (undone = true) } })
    await settle()
    expect(screen.getByRole("region", { name: /Notifications/ })).toBeTruthy()
    expect(screen.getByText("Task archived")).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Undo" }))
    expect(undone).toBe(true)
    await settle()
    expect(screen.queryByText("Task archived")).toBeNull()
  })
})
