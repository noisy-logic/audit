import { beforeEach, describe, expect, test } from "bun:test"
import { toaster } from "@kobalte/core/toast"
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
    expect(
      screen.getByText("Website").closest("[aria-current]")?.getAttribute("aria-current"),
    ).toBe("page")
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

  test("a right-to-left name reads in its own direction; a ref finds its project and the jump", async () => {
    const { screen, user } = render(() => (
      <Breadcrumbs
        type={{ label: "Projects", href: "#projects" }}
        object="مشروع الإطلاق"
        siblings={[
          { id: "rtl", label: "مشروع الإطلاق", keywords: "مشروع-الإطلاق", href: "#rtl" },
          { id: "eng", label: "Engineering", keywords: "engineering", href: "#eng" },
          { id: "ops", label: "Operations", keywords: "ops", href: "#ops" },
        ]}
        jumpTo={(query) =>
          query === "engineering#34"
            ? { id: "task", label: "engineering#34", href: "#eng-34" }
            : undefined
        }
        switchLabel="Switch project"
      />
    ))
    const name = screen.getByText("مشروع الإطلاق")
    expect(name.getAttribute("dir")).toBe("auto")
    await user.click(screen.getByRole("button", { name: "Switch project" }))
    await settle()
    const switcher = within(screen.getByRole("dialog", { name: "Switch project" }))
    expect(switcher.getByRole("link", { name: "مشروع الإطلاق" }).getAttribute("aria-current")).toBe(
      "page",
    )
    const links = () => switcher.getAllByRole("link").map((link) => link.getAttribute("href"))
    await user.keyboard("engineering#34")
    expect(links()).toEqual(["#eng-34", "#eng"])
    await user.clear(switcher.getByRole("searchbox"))
    await user.keyboard("OPS/Runbook")
    expect(links()).toEqual(["#ops"])
  })

  test("in the switcher, Enter opens the one project found and Escape closes with text typed", async () => {
    const opened: Array<string> = []
    const { screen, user } = render(() => (
      <Breadcrumbs
        type={{ label: "Projects", href: "#projects" }}
        object="Engineering"
        siblings={[
          { id: "eng", label: "Engineering", href: "#eng" },
          { id: "mkt", label: "Marketing", href: "#mkt" },
        ]}
        switchLabel="Switch project"
      />
    ))
    const follow = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLAnchorElement)) return
      event.preventDefault()
      opened.push(event.target.getAttribute("href") ?? "")
    }
    document.addEventListener("click", follow)
    const trigger = screen.getByRole("button", { name: "Switch project" })
    await user.click(trigger)
    await settle()
    await user.keyboard("mark{Enter}")
    expect(opened).toEqual(["#mkt"])
    await settle()
    expect(screen.queryByRole("dialog", { name: "Switch project" })).toBeNull()

    await user.click(trigger)
    await settle()
    await user.keyboard("eng{Escape}")
    await settle()
    expect(screen.queryByRole("dialog", { name: "Switch project" })).toBeNull()
    expectFocus(trigger)
    document.removeEventListener("click", follow)
  })
})

describe("Toast", () => {
  // The toasts of another file's tests stay in the one toaster there is.
  beforeEach(() => void toaster.clear())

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

  test("stays while hovered for as long as it was given, and expires only when it goes", async () => {
    let expired = 0
    const { screen, user } = render(() => <Toaster />)
    toast({ title: "Saved engineering#409", duration: 150, onExpire: () => expired++ })
    await settle()
    await user.hover(screen.getByText("Saved engineering#409"))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.getByText("Saved engineering#409")).toBeTruthy()
    expect(expired).toBe(0)
    await user.unhover(screen.getByText("Saved engineering#409"))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.queryByText("Saved engineering#409")).toBeNull()
    expect(expired).toBe(1)
  })

  test("one with an action outlasts a shorter time, and F8 reaches it", async () => {
    const { screen, user } = render(() => <Toaster />)
    toast({
      title: "Deleted engineering#409",
      duration: 150,
      action: { label: "Undo", onClick: () => {} },
    })
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy()
    screen.getByRole("region", { name: "Notifications (F8)" })
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }))
    // Straight on its action, not on the list or the toast, which do nothing.
    expectFocus(screen.getByRole("button", { name: "Undo" }))
    // A status that is no list item: an `li` may not have that role.
    expect(screen.getByRole("status").tagName).toBe("DIV")
    expect(screen.getByRole("status").tabIndex).toBe(-1)
    await user.click(screen.getByRole("button", { name: "Undo" }))
    await settle()
  })

  test("F8 lands on the newest toast's action, not on an older one's", async () => {
    render(() => <Toaster />)
    toast({ title: "Added #1", action: { label: "Open", onClick: () => {} } })
    toast({ title: "Deleted #1", action: { label: "Undo", onClick: () => {} } })
    await settle()
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }))
    await settle()
    expect(document.activeElement?.textContent).toBe("Undo")
  })

  test("F8 with no toast shown leaves focus where it is", async () => {
    render(() => (
      <>
        <button>Board</button>
        <Toaster />
      </>
    ))
    await settle()
    const button = document.querySelector("button")!
    button.focus()
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }))
    expectFocus(button)
  })

  test("Escape in a toast reached with F8 closes it and gives focus back", async () => {
    const { screen, user } = render(() => (
      <>
        <button>Board</button>
        <Toaster />
      </>
    ))
    toast({ title: "Deleted engineering#409", action: { label: "Undo", onClick: () => {} } })
    await settle()
    const button = screen.getByRole("button", { name: "Board" })
    button.focus()
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }))
    expectFocus(screen.getByRole("button", { name: "Undo" }))
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByText("Deleted engineering#409")).toBeNull()
    expectFocus(button)
  })

  test("Undo used from the keyboard gives focus back to where F8 was pressed", async () => {
    const { screen, user } = render(() => (
      <>
        <button>Board</button>
        <Toaster />
      </>
    ))
    toast({ title: "Deleted engineering#409", action: { label: "Undo", onClick: () => {} } })
    await settle()
    const button = screen.getByRole("button", { name: "Board" })
    button.focus()
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "F8", code: "F8", bubbles: true }))
    await user.keyboard("{Enter}")
    await settle()
    expect(screen.queryByText("Deleted engineering#409")).toBeNull()
    expectFocus(button)
  })

  test("an action used is not an expiry", async () => {
    let expired = 0
    const { screen, user } = render(() => <Toaster />)
    toast({
      title: "Deleted",
      action: { label: "Undo", onClick: () => {} },
      onExpire: () => expired++,
    })
    await settle()
    await user.click(screen.getByRole("button", { name: "Undo" }))
    await settle()
    expect(screen.queryByText("Deleted")).toBeNull()
    expect(expired).toBe(0)
  })
})
