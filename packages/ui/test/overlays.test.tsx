import "../../../apps/web/test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { cleanup, render, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { Button } from "../src/button.tsx"
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "../src/menu.tsx"
import { Select } from "../src/select.tsx"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../src/tooltip.tsx"
// Uses Lingui macros: loaded after dom.ts registers their mock.
const { Dialog, DialogContent, DialogTitle, DialogTrigger } = await import("../src/dialog.tsx")

afterEach(cleanup)

const page = () => within(document.body)

/** Text of the focused element; comparing elements directly prints the whole DOM on failure. */
const focused = () => document.activeElement?.textContent ?? null

const gone = (role: string) =>
  waitFor(() => expect(page().queryByRole(role)).toBeNull(), { timeout: 2000 })

describe("Dialog", () => {
  const Example = () => (
    <Dialog>
      <DialogTrigger render={<Button />}>Rename</DialogTrigger>
      <DialogContent>
        <DialogTitle>Rename doc</DialogTitle>
        <input aria-label="Title" />
      </DialogContent>
    </Dialog>
  )

  test("opens with focus inside, closes on Escape and returns focus to its trigger", async () => {
    const user = userEvent.setup()
    render(<Example />)
    const trigger = page().getByRole("button", { name: "Rename" })
    await user.click(trigger)
    const dialog = await page().findByRole("dialog", { name: "Rename doc" })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))

    await user.keyboard("{Escape}")
    await gone("dialog")
    await waitFor(() => expect(document.activeElement === trigger).toBe(true))
  })

  test("the close button is named and closes the dialog", async () => {
    const user = userEvent.setup()
    render(<Example />)
    await user.click(page().getByRole("button", { name: "Rename" }))
    const dialog = await page().findByRole("dialog")
    await user.click(within(dialog).getByRole("button", { name: "Close" }))
    await gone("dialog")
  })
})

describe("Menu", () => {
  test("arrow keys move between items, Enter picks one and focus returns to the trigger", async () => {
    const user = userEvent.setup()
    const picked: string[] = []
    render(
      <Menu>
        <MenuTrigger render={<Button />}>Actions</MenuTrigger>
        <MenuContent>
          <MenuItem onClick={() => picked.push("rename")}>Rename</MenuItem>
          <MenuItem onClick={() => picked.push("archive")}>Archive</MenuItem>
          <MenuItem disabled onClick={() => picked.push("delete")}>
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>,
    )
    const trigger = page().getByRole("button", { name: "Actions" })
    trigger.focus()
    await user.keyboard("{Enter}")
    const menu = await page().findByRole("menu")
    await waitFor(() => expect(focused()).toBe("Rename"))
    expect(menu.contains(document.activeElement)).toBe(true)
    await user.keyboard("{ArrowDown}")
    expect(focused()).toBe("Archive")
    // A disabled item can be reached but not picked; the list then loops to the first item.
    await user.keyboard("{ArrowDown}")
    expect(focused()).toBe("Delete")
    await user.keyboard("{Enter}")
    expect(picked).toEqual([])
    await user.keyboard("{ArrowDown}")
    expect(focused()).toBe("Rename")
    await user.keyboard("{ArrowDown}{Enter}")
    expect(picked).toEqual(["archive"])
    await gone("menu")
    await waitFor(() => expect(document.activeElement === trigger).toBe(true))
  })

  test("Escape closes the menu without picking anything", async () => {
    const user = userEvent.setup()
    const picked: string[] = []
    render(
      <Menu>
        <MenuTrigger render={<Button />}>Actions</MenuTrigger>
        <MenuContent>
          <MenuItem onClick={() => picked.push("rename")}>Rename</MenuItem>
        </MenuContent>
      </Menu>,
    )
    await user.click(page().getByRole("button", { name: "Actions" }))
    await page().findByRole("menu")
    await user.keyboard("{Escape}")
    await gone("menu")
    expect(picked).toEqual([])
  })

  test("ArrowRight opens a submenu and ArrowLeft closes it again", async () => {
    const user = userEvent.setup()
    render(
      <Menu>
        <MenuTrigger render={<Button />}>Actions</MenuTrigger>
        <MenuContent>
          <MenuSub>
            <MenuSubTrigger>Move to</MenuSubTrigger>
            <MenuSubContent>
              <MenuItem>Backlog</MenuItem>
            </MenuSubContent>
          </MenuSub>
        </MenuContent>
      </Menu>,
    )
    page().getByRole("button", { name: "Actions" }).focus()
    await user.keyboard("{Enter}")
    await waitFor(() => expect(focused()).toBe("Move to"))
    await user.keyboard("{ArrowRight}")
    await waitFor(() => expect(focused()).toBe("Backlog"))
    await user.keyboard("{ArrowLeft}")
    await waitFor(() => expect(page().queryByRole("menuitem", { name: "Backlog" })).toBeNull())
    expect(focused()).toBe("Move to")
  })
})

describe("Tooltip", () => {
  test("opens when its trigger gets keyboard focus and names nothing else", async () => {
    const user = userEvent.setup()
    render(
      <TooltipProvider>
        <button type="button">Before</button>
        <Tooltip>
          <TooltipTrigger render={<Button aria-label="Settings" />}>S</TooltipTrigger>
          <TooltipContent>Channel settings</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )
    page().getByRole("button", { name: "Before" }).focus()
    await user.tab()
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Settings")
    expect(await page().findByText("Channel settings")).toBeTruthy()
    await user.keyboard("{Escape}")
    await waitFor(() => expect(page().queryByText("Channel settings")).toBeNull())
  })
})

describe("overlays inside a dialog", () => {
  function Nested() {
    const [column, setColumn] = useState("todo")
    const [picked, setPicked] = useState("")
    return (
      <Dialog defaultOpen>
        <DialogContent>
          <DialogTitle>Move task</DialogTitle>
          <Select
            aria-label="Column"
            value={column}
            onValueChange={setColumn}
            options={[
              { value: "todo", label: "To do" },
              { value: "doing", label: "Doing" },
            ]}
          />
          <Menu>
            <MenuTrigger render={<Button />}>More</MenuTrigger>
            <MenuContent>
              <MenuItem onClick={() => setPicked("archived")}>Archive</MenuItem>
            </MenuContent>
          </Menu>
          <output>{picked}</output>
        </DialogContent>
      </Dialog>
    )
  }

  test("Escape in a select closes only the select; the dialog stays open", async () => {
    const user = userEvent.setup()
    render(<Nested />)
    const dialog = await page().findByRole("dialog", { name: "Move task" })
    const combobox = within(dialog).getByRole("combobox", { name: "Column" })
    await user.click(combobox)
    await page().findByRole("listbox")
    await user.keyboard("{Escape}")
    await gone("listbox")
    expect(page().getByRole("dialog", { name: "Move task" })).toBeTruthy()
  })

  test("a select picks a value from inside a dialog", async () => {
    const user = userEvent.setup()
    render(<Nested />)
    const combobox = within(await page().findByRole("dialog")).getByRole("combobox")
    await user.click(combobox)
    await user.click(await page().findByRole("option", { name: "Doing" }))
    await waitFor(() => expect(combobox.textContent).toContain("Doing"))
    expect(page().getByRole("dialog")).toBeTruthy()
  })

  test("a menu item clicked inside a dialog runs and leaves the dialog open", async () => {
    const user = userEvent.setup()
    render(<Nested />)
    const dialog = await page().findByRole("dialog")
    await user.click(within(dialog).getByRole("button", { name: "More" }))
    await user.click(await page().findByRole("menuitem", { name: "Archive" }))
    await gone("menu")
    expect(page().getByRole("dialog").textContent).toContain("archived")
  })
})

describe("PortalScope", () => {
  test("puts its attributes on the portal of dialogs and menus opened below it", async () => {
    const { PortalScope } = await import("../src/portal-scope.tsx")
    const user = userEvent.setup()
    render(
      <PortalScope attributes={{ "data-audit-component": "probe" }}>
        <Dialog>
          <DialogTrigger render={<Button />}>Open dialog</DialogTrigger>
          <DialogContent>
            <DialogTitle>Scoped</DialogTitle>
          </DialogContent>
        </Dialog>
        <Menu>
          <MenuTrigger render={<Button />}>Open menu</MenuTrigger>
          <MenuContent>
            <MenuItem>Scoped item</MenuItem>
          </MenuContent>
        </Menu>
      </PortalScope>,
    )
    await user.click(page().getByRole("button", { name: "Open dialog" }))
    const dialog = await page().findByRole("dialog", { name: "Scoped" })
    expect(dialog.closest('[data-audit-component="probe"]')).not.toBeNull()
    await user.keyboard("{Escape}")
    await gone("dialog")
    await user.click(page().getByRole("button", { name: "Open menu" }))
    const item = await page().findByRole("menuitem", { name: "Scoped item" })
    expect(item.closest('[data-audit-component="probe"]')).not.toBeNull()
  })

  test("leaves popups outside a scope unmarked", async () => {
    const user = userEvent.setup()
    render(
      <Dialog>
        <DialogTrigger render={<Button />}>Plain</DialogTrigger>
        <DialogContent>
          <DialogTitle>Unscoped</DialogTitle>
        </DialogContent>
      </Dialog>,
    )
    await user.click(page().getByRole("button", { name: "Plain" }))
    const dialog = await page().findByRole("dialog", { name: "Unscoped" })
    expect(dialog.closest("[data-audit-component]")).toBeNull()
  })
})
