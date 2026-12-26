import { createStore, type Readable } from "../store.ts"
import { registerShortcut } from "./keys.ts"

/** Whether the shortcuts dialog is open; anything (the sidebar menu, the `?` key) can open it. */
const open = createStore(false)

export const shortcutsHelpOpen: Readable<boolean> = open

export const setShortcutsHelpOpen = (next: boolean): void => open.set(next)

export const toggleShortcutsHelp = (): void => open.set(!open.get())

export const openShortcutsHelp = (): void => open.set(true)

/** `?` opens or closes the list, except while typing or inside other dialogs and menus. */
export const registerHelpShortcut = (): (() => void) =>
  registerShortcut({
    keys: ["?"],
    run: (event) => {
      event.preventDefault()
      toggleShortcutsHelp()
    },
  })
