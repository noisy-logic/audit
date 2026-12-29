import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { Dialog } from "../src/dialog.tsx"
import { Menu } from "../src/menu.tsx"
import { focused, render, settle } from "./dom.ts"

/** A menu whose item opens a dialog with a form: a name field, selected, and a submit button. */
const setup = () => {
  const submitted: Array<string> = []
  const [open, setOpen] = createSignal(false)
  const rendered = render(() => (
    <>
      <Menu
        entries={[{ label: "Rename…", onSelect: () => setOpen(true) }]}
        trigger={(trigger) => <button {...trigger}>View</button>}
      />
      <Dialog open={open()} onOpenChange={setOpen} title="Rename">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            submitted.push(
              (event.currentTarget.elements.namedItem("name") as HTMLInputElement).value,
            )
          }}
        >
          <input
            name="name"
            aria-label="Name"
            value="Urgent"
            onFocus={(event) => event.currentTarget.select()}
          />
          <button type="submit">Save</button>
        </form>
      </Dialog>
    </>
  ))
  return { ...rendered, submitted, open }
}

describe("a key that opens a dialog from a menu", () => {
  for (const [name, key] of [
    ["Enter", "{Enter}"],
    ["Space", " "],
    ["Enter held down", "{Enter>4/}"],
    ["Space held down", "{ >4/}"],
  ] as const) {
    test(`${name} on the item does nothing inside the dialog it opens`, async () => {
      const { screen, user, submitted, open } = setup()
      screen.getByRole("button", { name: "View" }).focus()
      await user.keyboard("{Enter}")
      await settle()
      await user.keyboard(key)
      await settle()
      const field = screen.getByRole("textbox", { name: "Name" })
      expect(open()).toBe(true)
      expect(focused()).toBe(field)
      expect(submitted).toEqual([])
      expect((field as HTMLInputElement).value).toBe("Urgent")
      // A key pressed inside the dialog acts there.
      await user.keyboard("{Enter}")
      expect(submitted).toEqual(["Urgent"])
    })
  }
})
