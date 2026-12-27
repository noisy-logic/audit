import "../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, fireEvent } from "@testing-library/react"
import { renderWithProviders } from "../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock.
const { useNavigationShortcuts } = await import("./shortcuts-keys.ts")
const { commandPaletteOpen, setCommandPaletteOpen } = await import("@audit/web-core/palette/store")
const { useStore } = await import("../lib/use-store.ts")

function Harness() {
  useNavigationShortcuts()
  const paletteOpen = useStore(commandPaletteOpen)
  return (
    <div>
      <output aria-label="Palette">{paletteOpen ? "open" : "closed"}</output>
      <input aria-label="Title" />
      <textarea aria-label="Notes" />
      <div
        contentEditable
        suppressContentEditableWarning
        aria-label="Editor"
        className="ProseMirror"
      >
        text
      </div>
      <dialog open aria-label="Dialog">
        <button type="button">Inside</button>
      </dialog>
      <button type="button">Page button</button>
    </div>
  )
}

const press = (target: Element, key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    fireEvent.keyDown(target, { key, ...init })
  })

beforeEach(() => act(() => setCommandPaletteOpen(false)))
afterEach(cleanup)

describe("/ and g shortcuts", () => {
  test("/ opens search and g then d goes to docs from the page", async () => {
    const view = await renderWithProviders(<Harness />, { route: "/inbox" })
    const page = view.getByRole("button", { name: "Page button" })
    await press(page, "/")
    expect(view.getByLabelText("Palette").textContent).toBe("open")
    act(() => setCommandPaletteOpen(false))

    await press(page, "g")
    await press(page, "d")
    expect(view.router.state.location.pathname).toBe("/docs")
    await press(document.body, "g")
    await press(document.body, "h")
    expect(view.router.state.location.pathname).toBe("/")
  })

  test.each([
    ["an input", "Title"],
    ["a textarea", "Notes"],
    ["the editor", "Editor"],
  ])("never fire while typing in %s", async (_, label) => {
    const view = await renderWithProviders(<Harness />, { route: "/inbox" })
    const field = view.getByLabelText(label)
    await press(field, "/")
    await press(field, "g")
    await press(field, "d")
    expect(view.getByLabelText("Palette").textContent).toBe("closed")
    expect(view.router.state.location.pathname).toBe("/inbox")
  })

  test("never fire inside a dialog", async () => {
    const view = await renderWithProviders(<Harness />, { route: "/inbox" })
    const inside = view.getByRole("button", { name: "Inside" })
    await press(inside, "/")
    await press(inside, "g")
    await press(inside, "d")
    expect(view.getByLabelText("Palette").textContent).toBe("closed")
    expect(view.router.state.location.pathname).toBe("/inbox")
  })

  test.each([["ctrlKey"], ["metaKey"], ["altKey"]])("never fire with %s", async (modifier) => {
    const view = await renderWithProviders(<Harness />, { route: "/inbox" })
    const page = view.getByRole("button", { name: "Page button" })
    await press(page, "/", { [modifier]: true })
    await press(page, "g", { [modifier]: true })
    await press(page, "d")
    await press(page, "g")
    await press(page, "d", { [modifier]: true })
    expect(view.getByLabelText("Palette").textContent).toBe("closed")
    expect(view.router.state.location.pathname).toBe("/inbox")
  })

  test("the second key must follow g; typing after g in a field does not navigate", async () => {
    const view = await renderWithProviders(<Harness />, { route: "/inbox" })
    const page = view.getByRole("button", { name: "Page button" })
    await press(page, "g")
    await press(view.getByLabelText("Title"), "d")
    await press(page, "x")
    await press(page, "d")
    expect(view.router.state.location.pathname).toBe("/inbox")
  })
})
