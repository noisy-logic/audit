import "../../test/dom.ts"
import { afterEach, describe, expect, test } from "bun:test"
import { registerShortcut, singleKeyShortcuts } from "./keys.ts"

const press = (target: EventTarget, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))

const stops: Array<() => void> = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  document.body.replaceChildren()
})

/** A page with `n` and `g p` bound; returns what ran. */
const shortcuts = () => {
  const ran: Array<string> = []
  stops.push(
    registerShortcut({ keys: ["n"], run: () => ran.push("n") }),
    registerShortcut({ sequence: ["g", "p"], run: () => ran.push("g p") }),
  )
  return ran
}

describe("letters typed into a field that goes away", () => {
  test("do not run the page's shortcuts while the typing goes on", () => {
    const ran = shortcuts()
    const field = document.body.appendChild(document.createElement("input"))
    field.focus()
    press(field, "z")
    // The field is redrawn under the typist: focus falls to the page.
    field.remove()
    for (const key of ["g", "p", "n"]) press(document.body, key)
    expect(ran).toEqual([])

    // Back in the page, the same keys are shortcuts again once the typist clicks.
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))
    press(document.body, "n")
    expect(ran).toEqual(["n"])
  })

  test("a field closed with Escape hands the next keys to the page", () => {
    const ran = shortcuts()
    const field = document.body.appendChild(document.createElement("input"))
    field.focus()
    press(field, "z")
    // Escape closes the palette the field was in: it goes, and focus with it.
    press(field, "Escape")
    field.remove()
    for (const key of ["g", "p"]) press(document.body, key)
    expect(ran).toEqual(["g p"])
  })

  test("a field still there that was left on purpose hands the next key to the page", () => {
    const ran = shortcuts()
    const field = document.body.appendChild(document.createElement("input"))
    field.focus()
    press(field, "z")
    field.blur()
    press(document.body, "n")
    expect(ran).toEqual(["n"])
  })
})

describe("the single-key switch", () => {
  afterEach(() => singleKeyShortcuts.set(true))

  test("off, letters and sequences run nothing; chords and a widget's keys still do", () => {
    const ran = shortcuts()
    stops.push(
      registerShortcut({ chord: { code: "KeyK" }, run: () => ran.push("ctrl k") }),
      registerShortcut({ keys: ["ArrowDown"], run: () => ran.push("down") }),
    )
    singleKeyShortcuts.set(false)
    document.body.focus()
    for (const key of ["n", "g", "p"]) press(document.body, key)
    press(document.body, "ArrowDown")
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }),
    )
    expect(ran).toEqual(["down", "ctrl k"])

    singleKeyShortcuts.set(true)
    press(document.body, "n")
    expect(ran).toEqual(["down", "ctrl k", "n"])
  })
})
