import { describe, expect, test } from "bun:test"
import { createSignal, Show } from "solid-js"
import { Button } from "../src/button.tsx"
import { ConfirmDialog, Dialog, TypedConfirmDialog } from "../src/dialog.tsx"
import { Field, Input } from "../src/field.tsx"
import { Menu } from "../src/menu.tsx"
import { expectFocus, focused, render, settle } from "./dom.ts"

describe("Dialog", () => {
  test("traps Tab inside, closes on Escape and gives focus back to what opened it", async () => {
    const [open, setOpen] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Button onClick={() => setOpen(true)}>Rename</Button>
        <Dialog
          open={open()}
          onOpenChange={setOpen}
          title="Rename project"
          description="Links keep working."
          footer={<Button variant="primary">Save</Button>}
        >
          <Field label="Name">
            <Input value="Website" />
          </Field>
        </Dialog>
      </>
    ))
    const opener = screen.getByRole("button", { name: "Rename" })
    await user.click(opener)
    await settle()
    const dialog = screen.getByRole("dialog", { name: "Rename project" })
    expect(dialog.getAttribute("aria-describedby")).toBe(screen.getByText("Links keep working.").id)
    // It opens on its first field, not on the header's close button.
    expectFocus(screen.getByRole("textbox", { name: "Name" }))
    for (let step = 0; step < 4; step++) {
      await user.tab()
      expect(dialog.contains(focused())).toBe(true)
    }
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog")).toBeNull()
    expectFocus(opener)
  })

  test("gives focus back to the opener's successor when the page drew it again meanwhile", async () => {
    const [open, setOpen] = createSignal(false)
    const [version, setVersion] = createSignal(0)
    const { screen, user } = render(() => (
      <>
        <Show when={version() + 1} keyed>
          {(_version) => (
            <Button id="card-7" onClick={() => setOpen(true)}>
              Card
            </Button>
          )}
        </Show>
        <Dialog open={open()} onOpenChange={setOpen} title="Theme">
          <p>Dark</p>
        </Dialog>
      </>
    ))
    await user.click(screen.getByRole("button", { name: "Card" }))
    await settle()
    setVersion(1)
    await user.keyboard("{Escape}")
    await settle()
    expectFocus(screen.getByRole("button", { name: "Card" }))
  })

  test("opened from a menu's item, it keeps focus while open and gives it to the menu's button however it closes", async () => {
    const [open, setOpen] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Menu
          entries={[{ label: "Save as a view…", onSelect: () => setOpen(true) }]}
          trigger={(trigger) => <Button {...trigger}>Views</Button>}
        />
        <Dialog open={open()} onOpenChange={setOpen} title="Save view">
          <Field label="Name">
            <Input value="Sprint" />
          </Field>
        </Dialog>
      </>
    ))
    const views = screen.getByRole("button", { name: "Views" })
    await user.click(views)
    await user.click(await screen.findByRole("menuitem", { name: "Save as a view…" }))
    await settle()
    const field = screen.getByRole("textbox", { name: "Name" })
    let lost = 0
    field.addEventListener("focusout", () => lost++)
    // As long as the kit used to go on giving focus back.
    for (let turn = 0; turn < 6; turn++) await settle()
    expect(lost).toBe(0)
    expectFocus(field)
    // Closed by the page, as a submit does, not by a key or its own button.
    setOpen(false)
    await settle()
    await settle()
    expectFocus(views)
  })

  test("opens on the field marked data-autofocus when a choice comes before it", async () => {
    const { screen } = render(() => (
      <Dialog open onOpenChange={() => {}} title="Confirm it is you">
        <label>
          <input type="radio" name="way" checked />
          Password
        </label>
        <Field label="Password">
          <Input type="password" data-autofocus="" />
        </Field>
      </Dialog>
    ))
    await settle()
    expectFocus(screen.getByLabelText("Password", { selector: "input[type=password]" }))
  })

  test("opened from inside another dialog after focus moved there, it takes focus, and Escape closes one at a time", async () => {
    const [outer, setOuter] = createSignal(false)
    const [inner, setInner] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Button onClick={() => setOuter(true)}>Settings</Button>
        <Dialog open={outer()} onOpenChange={setOuter} title="Settings">
          <Field label="Name">
            <Input />
          </Field>
          <Button onClick={() => setInner(true)}>Rename</Button>
        </Dialog>
        <Dialog open={inner()} onOpenChange={setInner} title="Rename">
          <Field label="New name">
            <Input />
          </Field>
        </Dialog>
      </>
    ))
    const opener = screen.getByRole("button", { name: "Settings" })
    await user.click(opener)
    await settle()
    // The outer dialog's focus trap has seen focus inside it before the inner one opens.
    const rename = screen.getByRole("button", { name: "Rename" })
    await user.click(rename)
    await settle()
    expectFocus(screen.getByRole("textbox", { name: "New name" }))
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog", { name: "Rename" })).toBeNull()
    expectFocus(rename)
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("dialog")).toBeNull()
    expectFocus(opener)
  })
})

describe("ConfirmDialog", () => {
  test("is an alert dialog; confirming runs the action and closes it", async () => {
    const [open, setOpen] = createSignal(true)
    let confirmed = 0
    const { screen, user } = render(() => (
      <ConfirmDialog
        open={open()}
        onOpenChange={setOpen}
        title="Delete web#128?"
        description="This cannot be undone."
        confirmLabel="Delete task"
        danger
        onConfirm={() => {
          confirmed++
        }}
      />
    ))
    await settle()
    expect(screen.getByRole("alertdialog", { name: "Delete web#128?" })).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Delete task" }))
    await settle()
    expect(confirmed).toBe(1)
    expect(open()).toBe(false)
  })
})

describe("TypedConfirmDialog", () => {
  test("the confirm button stays disabled until the exact name is typed", async () => {
    const [open, setOpen] = createSignal(true)
    const { screen, user } = render(() => (
      <TypedConfirmDialog
        open={open()}
        onOpenChange={setOpen}
        title="Delete project?"
        description="Everything in it is deleted."
        confirmLabel="Delete project"
        name="website-relaunch"
        onConfirm={() => {}}
      />
    ))
    await settle()
    const confirm = screen.getByRole("button", { name: "Delete project" }) as HTMLButtonElement
    const input = screen.getByRole("textbox", { name: "Type website-relaunch to confirm" })
    expect(confirm.disabled).toBe(true)
    await user.type(input, "website")
    expect(confirm.disabled).toBe(true)
    await user.type(input, "-relaunch")
    expect(confirm.disabled).toBe(false)
  })
})
