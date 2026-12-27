import { registerShortcut } from "../shortcuts/keys.ts"
import { createStore, type Readable } from "../store.ts"

/** Whether the command palette is open; anything (the header search button, menus) can open it. */
const open = createStore(false)

export const commandPaletteOpen: Readable<boolean> = open

export const setCommandPaletteOpen = (next: boolean): void => open.set(next)

export const toggleCommandPalette = (): void => open.set(!open.get())

export const openCommandPalette = (): void => open.set(true)

/** Ctrl/⌘K opens or closes the palette from anywhere; returns the function that removes it. */
export const registerPaletteShortcut = (): (() => void) =>
  registerShortcut({
    chord: { key: "k" },
    run: (event) => {
      event.preventDefault()
      toggleCommandPalette()
    },
  })
