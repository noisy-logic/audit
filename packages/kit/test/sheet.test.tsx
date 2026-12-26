import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Button } from "../src/button.tsx"
import { ResizablePanes, ResizeHandle } from "../src/resizable.tsx"
import { BottomSheet, SidePanel } from "../src/sheet.tsx"
import { expectFocus, render, settle } from "./dom.ts"

describe("SidePanel", () => {
  test("leaves the page usable, closes on Escape and from its close button, and returns focus", async () => {
    const [open, setOpen] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Button onClick={() => setOpen(true)}>Open WEB-128</Button>
        <SidePanel open={open()} onOpenChange={setOpen} title="WEB-128">
          <p>Details</p>
        </SidePanel>
      </>
    ))
    const opener = screen.getByRole("button", { name: "Open WEB-128" })
    await user.click(opener)
    await settle()
    const panel = screen.getByRole("dialog", { name: "WEB-128" })
    expect(panel.getAttribute("aria-modal")).toBeNull()
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog")).toBeNull()
    expectFocus(opener)
    await user.click(opener)
    await settle()
    await user.click(screen.getByRole("button", { name: "Close" }))
    await settle()
    expect(open()).toBe(false)
  })

  test("its edge resizes it from the keyboard between 320 and 480 px", async () => {
    const { screen, user } = render(() => (
      <SidePanel open onOpenChange={() => {}} title="Thread">
        <p>Messages</p>
      </SidePanel>
    ))
    await settle()
    const handle = screen.getByRole("separator")
    handle.focus()
    await user.keyboard("{ArrowLeft}")
    expect(handle.getAttribute("aria-valuenow")).toBe("416")
    await user.keyboard("{End}")
    expect(handle.getAttribute("aria-valuenow")).toBe("480")
    await user.keyboard("{ArrowLeft}")
    expect(handle.getAttribute("aria-valuenow")).toBe("480")
  })
})

describe("BottomSheet", () => {
  test("is a modal dialog with a title that Escape closes", async () => {
    const [open, setOpen] = createSignal(true)
    const { screen, user } = render(() => (
      <BottomSheet open={open()} onOpenChange={setOpen} title="Task actions">
        <button type="button">Edit</button>
      </BottomSheet>
    ))
    await settle()
    expect(screen.getByRole("dialog", { name: "Task actions" })).toBeTruthy()
    await user.keyboard("{Escape}")
    await settle()
    expect(open()).toBe(false)
  })
})

describe("ResizeHandle", () => {
  test("is a focusable separator: arrows step 16 px, Home and End go to the limits", async () => {
    const [size, setSize] = createSignal(260)
    const { screen, user } = render(() => (
      <ResizeHandle
        size={size()}
        min={200}
        max={480}
        onResize={setSize}
        edge="end"
        label="Sidebar"
      />
    ))
    await user.tab()
    const handle = screen.getByRole("separator", { name: "Resize: Sidebar" })
    expectFocus(handle)
    await user.keyboard("{ArrowRight}")
    expect(size()).toBe(276)
    await user.keyboard("{Home}")
    expect(size()).toBe(200)
    await user.keyboard("{ArrowLeft}")
    expect(size()).toBe(200)
    expect(handle.getAttribute("aria-valuemin")).toBe("200")
  })

  test("panes name the pane their splitter controls", () => {
    const { screen } = render(() => (
      <ResizablePanes label="Channels" start={<p>List</p>}>
        <p>Messages</p>
      </ResizablePanes>
    ))
    const handle = screen.getByRole("separator")
    expect(document.getElementById(handle.getAttribute("aria-controls") ?? "")?.textContent).toBe(
      "List",
    )
  })
})
