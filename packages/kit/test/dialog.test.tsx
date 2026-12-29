import { describe, expect, test } from "bun:test"
import { createSignal, For, Show, type JSX } from "solid-js"
import { Button } from "../src/button.tsx"
import { ConfirmDialog, Dialog, TypedConfirmDialog } from "../src/dialog.tsx"
import { Field, Input } from "../src/field.tsx"
import { DateField } from "../src/date.tsx"
import { Menu } from "../src/menu.tsx"
import { Combobox, Select } from "../src/select.tsx"
import { expectFocus, focused, render, settle } from "./dom.ts"

type Screen = ReturnType<typeof render>["screen"]
type User = ReturnType<typeof render>["user"]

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

  test("a focused button replaced by the form it opens leaves focus inside, and that untouched form closes without asking", async () => {
    const [open, setOpen] = createSignal(true)
    const [adding, setAdding] = createSignal(false)
    const { screen, user } = render(() => (
      <>
        <Button>Behind</Button>
        <Dialog open={open()} onOpenChange={setOpen} title="Access" startOnTitle>
          <Show
            when={adding()}
            fallback={<Button onClick={() => setAdding(true)}>Link a sign-in</Button>}
          >
            <Field label="Provider">
              <Input />
            </Field>
          </Show>
        </Dialog>
      </>
    ))
    await settle()
    const dialog = screen.getByRole("dialog", { name: "Access" })
    await user.click(screen.getByRole("button", { name: "Link a sign-in" }))
    await settle()
    expect(dialog.contains(focused())).toBe(true)
    expectFocus(screen.getByRole("heading", { name: "Access" }))
    await user.keyboard("{Escape}")
    await settle()
    expect(screen.queryByRole("alertdialog")).toBeNull()
    expect(open()).toBe(false)
  })

  test("a focused row taken out of a list in it leaves the focus on the row now in its place", async () => {
    const [rows, setRows] = createSignal(["One", "Two"])
    const { screen, user } = render(() => (
      <Dialog open onOpenChange={() => {}} title="Sign-ins">
        <section>
          <h3>Linked</h3>
          <ul>
            <For each={rows()}>
              {(row) => (
                <li>
                  {row}
                  <Button onClick={() => setRows((all) => all.filter((other) => other !== row))}>
                    {`Remove ${row}`}
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </Dialog>
    ))
    await settle()
    await user.click(screen.getByRole("button", { name: "Remove One" }))
    await settle()
    expectFocus(screen.getByRole("button", { name: "Remove Two" }))
    await user.click(screen.getByRole("button", { name: "Remove Two" }))
    await settle()
    expectFocus(screen.getByRole("heading", { name: "Linked" }))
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

describe("Dialog with a list inside", () => {
  const options = [
    { value: "web", label: "Website" },
    { value: "app", label: "App" },
  ]
  type Kind = {
    name: string
    field: () => JSX.Element
    open: (screen: Screen, user: User) => Promise<void>
    popup: (screen: Screen) => HTMLElement
    /** The open list in the page, hidden from screen readers or not. */
    present: () => Element | null
  }
  const kinds: Kind[] = [
    {
      name: "a select",
      field: () => <Select label="Project" options={options} />,
      open: async (screen, user) => {
        screen.getByRole("button", { name: /^Project/ }).focus()
        await user.keyboard("{Enter}")
      },
      popup: (screen) => screen.getByRole("listbox"),
      present: () => document.querySelector("[role=listbox]"),
    },
    {
      name: "a combobox",
      field: () => <Combobox label="Assignee" options={options} />,
      open: async (screen, user) => {
        await user.click(screen.getByRole("combobox", { name: "Assignee" }))
      },
      popup: (screen) => screen.getByRole("listbox"),
      present: () => document.querySelector("[role=listbox]"),
    },
    {
      name: "a date picker",
      field: () => (
        <DateField label="Due date" value="2026-03-14" onChange={() => {}} locale="en-GB" />
      ),
      open: async (screen, user) => {
        await user.click(screen.getByRole("button", { name: "Choose date" }))
      },
      popup: (screen) => screen.getByRole("grid", { name: "March 2026" }),
      present: () => document.querySelector("[role=grid]"),
    },
    {
      name: "a menu",
      field: () => (
        <Menu
          entries={[{ label: "Duplicate", onSelect: () => {} }]}
          trigger={(trigger) => <Button {...trigger}>More</Button>}
        />
      ),
      open: async (screen, user) => {
        await user.click(screen.getByRole("button", { name: "More" }))
      },
      popup: (screen) => screen.getByRole("menu"),
      present: () => document.querySelector("[role=menu]"),
    },
  ]

  /** A form whose submit refuses an empty title, with `kind`'s field below it. */
  const renderForm = (kind: Kind, answer: "at once" | "from the server" = "at once") => {
    const [open, setOpen] = createSignal(true)
    const [error, setError] = createSignal<string>()
    return render(() => (
      <Dialog
        open={open()}
        onOpenChange={setOpen}
        title="New task"
        footer={
          <Button type="submit" form="new-task" variant="primary">
            Create
          </Button>
        }
      >
        <form
          id="new-task"
          onSubmit={(event) => {
            event.preventDefault()
            setError(undefined)
            if (answer === "at once") setError("Give the task a title.")
            else setTimeout(() => setError("Give the task a title."), 150)
          }}
        >
          <Field label="Title" error={error()}>
            <Input />
          </Field>
          {kind.field()}
        </form>
      </Dialog>
    ))
  }

  for (const kind of kinds) {
    test(`with ${kind.name}: after a refused submit it opens for screen readers too, and Escape closes it, then the dialog`, async () => {
      const { screen, user } = renderForm(kind)
      await settle()
      await user.click(screen.getByRole("button", { name: "Create" }))
      await settle()
      expectFocus(screen.getByRole("textbox", { name: "Title" }))

      await kind.open(screen, user)
      // The dialog hides what is added outside it a moment later; a popup stays out of that.
      await settle()
      await settle()
      const popup = kind.popup(screen)
      // Focus is in it (a combobox keeps it in its input) and stays there.
      const layer = popup.closest("[data-popper-positioner]")
      expect(layer?.contains(focused()) || focused()?.getAttribute("role") === "combobox").toBe(
        true,
      )

      await user.keyboard("{Escape}")
      await settle()
      expect(kind.present()).toBeNull()
      expect(screen.queryByRole("dialog", { name: "New task" })).not.toBeNull()
      await user.keyboard("{Escape}")
      await settle()
      expect(screen.queryByRole("dialog", { name: "New task" })).toBeNull()
    })
  }

  test("an error from the server takes focus for the submit that caused it, not once the person moved on", async () => {
    const { screen, user } = renderForm(kinds[0] as Kind, "from the server")
    await settle()
    const create = screen.getByRole("button", { name: "Create" })
    await user.click(create)
    await new Promise((resolve) => setTimeout(resolve, 250))
    const title = screen.getByRole("textbox", { name: "Title" })
    expectFocus(title)

    // Submitted again, the person goes on to the project before the answer comes.
    await user.click(create)
    const project = screen.getByRole("button", { name: /^Project/ })
    project.focus()
    await user.keyboard("{Enter}")
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(title.getAttribute("aria-invalid")).toBe("true")
    expect(screen.getByRole("listbox").contains(focused())).toBe(true)
  })
})
