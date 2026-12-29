import { describe, expect, test } from "bun:test"
import Pencil from "lucide-solid/icons/pencil"
import { Button, IconButton, Link } from "../src/button.tsx"
import { SplitButton } from "../src/split-button.tsx"
import { expectFocus, focused, render, settle } from "./dom.ts"

describe("Button", () => {
  test("is a native button: Enter and Space press it, Tab reaches it", async () => {
    let presses = 0
    const { screen, user } = render(() => <Button onClick={() => presses++}>Save</Button>)
    await user.tab()
    expectFocus(screen.getByRole("button", { name: "Save" }))
    await user.keyboard("{Enter}")
    await user.keyboard(" ")
    expect(presses).toBe(2)
  })

  test("while loading it is busy, cannot be pressed and keeps its label", async () => {
    let presses = 0
    const { screen, user } = render(() => (
      <Button loading onClick={() => presses++}>
        Saving
      </Button>
    ))
    const button = screen.getByRole("button", { name: /Saving/ })
    expect(button.getAttribute("aria-busy")).toBe("true")
    expect((button as HTMLButtonElement).disabled).toBe(true)
    await user.click(button)
    expect(presses).toBe(0)
  })
})

describe("IconButton", () => {
  test("is named by its label and shows it as a tooltip on keyboard focus", async () => {
    const { screen, user } = render(() => <IconButton label="Edit task" icon={Pencil} />)
    await user.tab()
    expectFocus(screen.getByRole("button", { name: "Edit task" }))
    await settle()
    expect(screen.getByRole("tooltip").textContent).toBe("Edit task")
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("tooltip")).toBeNull()
  })
})

describe("SplitButton", () => {
  test("runs the main action, and its chevron opens the other actions from the keyboard", async () => {
    const ran: Array<string> = []
    const { screen, user } = render(() => (
      <SplitButton
        onClick={() => ran.push("export")}
        menuLabel="More export formats"
        entries={[{ label: "Export as CSV", onSelect: () => ran.push("csv") }]}
      >
        Export
      </SplitButton>
    ))
    await user.tab()
    await user.keyboard("{Enter}")
    await user.tab()
    expectFocus(screen.getByRole("button", { name: "More export formats" }))
    await user.keyboard("{Enter}")
    await settle()
    expect(focused()?.textContent).toBe("Export as CSV")
    await user.keyboard("{Enter}")
    expect(ran).toEqual(["export", "csv"])
  })
})

describe("Link", () => {
  test("external links open in a new tab without the opener", () => {
    const { screen } = render(() => (
      <Link href="https://example.com" external>
        Docs
      </Link>
    ))
    const link = screen.getByRole("link", { name: "Docs" })
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toBe("noreferrer noopener")
  })
})

describe("IconButton with its tooltip", () => {
  test("still runs its own click handler", async () => {
    let presses = 0
    const { screen, user } = render(() => (
      <IconButton label="Open navigation" icon={Pencil} onClick={() => presses++} />
    ))
    await user.click(screen.getByRole("button", { name: "Open navigation" }))
    expect(presses).toBe(1)
  })
})
