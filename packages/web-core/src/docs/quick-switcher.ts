import { registerShortcut } from "../shortcuts/keys.ts"
import { createStore, type Readable } from "../store.ts"

const open = createStore(false)

/** Whether the quick switcher (find a document by title, alias or heading) is open. */
export const quickSwitcherOpen: Readable<boolean> = open

/** Opens or closes the quick switcher from anywhere (the `Ctrl/⌘ O` shortcut, the palette). */
export const setQuickSwitcherOpen = (next: boolean): void => open.set(next)

/** `Ctrl/⌘ O` opens or closes the quick switcher; returns the function that removes it. */
export const registerQuickSwitcherShortcut = (): (() => void) =>
  registerShortcut({
    chord: { code: "KeyO", shift: false, alt: false },
    run: (event) => {
      event.preventDefault()
      open.set(!open.get())
    },
  })
