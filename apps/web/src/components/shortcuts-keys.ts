import { useNavigate } from "@tanstack/react-router"
import { useEffect } from "react"
import { openCommandPalette } from "./palette/palette-store.ts"
import { useNavigationEntries } from "./shell/navigation.tsx"

/** How long after `g` the second key still counts. */
const SEQUENCE_MS = 1500

/** Where single-key shortcuts never apply: fields, editors, dialogs, menus and lists. */
const TYPING_OR_POPUP = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='textbox']",
  "[role='combobox']",
  "dialog",
  "[role='dialog']",
  "[role='alertdialog']",
  "[role='menu']",
  "[role='listbox']",
  ".ProseMirror",
  ".cm-editor",
].join(", ")

/** A modal dialog that is open, not one playing its closing animation. */
const OPEN_MODAL = "[role='dialog'][aria-modal='true']:not([data-ending-style]):not([data-closed])"

/**
 * Whether a single-key shortcut must ignore `event`: a Ctrl, ⌘ or Alt chord, a repeat or IME
 * composition, an event something else handled, or focus in a field, an editor, a dialog or a
 * menu. A modal dialog that is open blocks shortcuts wherever focus is.
 */
export function isShortcutBlocked(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return true
  if (event.ctrlKey || event.metaKey || event.altKey) return true
  const target = event.target
  if (target instanceof HTMLElement && target.isContentEditable) return true
  if (target instanceof Element && target.closest(TYPING_OR_POPUP) !== null) return true
  return document.querySelector(OPEN_MODAL) !== null
}

/**
 * `/` opens search and `g` then a letter goes to a main place (the registry's `goKey`s: `g h`
 * home, `g i` inbox, `g t` my tasks, `g c` chat, `g d` docs, `g p` projects). Never while
 * typing, in the editor, in a dialog or with a modifier. Shift is allowed for `/` only, for
 * keyboards that need it to type a slash.
 */
export function useNavigationShortcuts(): void {
  const navigate = useNavigate()
  const entries = useNavigationEntries()

  useEffect(() => {
    let pendingUntil = 0
    const onKeyDown = (event: KeyboardEvent) => {
      if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return
      const pending = pendingUntil > event.timeStamp
      pendingUntil = 0
      if (isShortcutBlocked(event)) return
      if (pending && !event.shiftKey) {
        const entry = entries.find((candidate) => candidate.goKey === event.key)
        if (entry === undefined) return
        // Captured before page handlers so `g c` never also quick-adds a board card.
        event.preventDefault()
        event.stopPropagation()
        void navigate({ to: entry.path })
        return
      }
      if (event.key === "/") {
        event.preventDefault()
        openCommandPalette()
        return
      }
      if (event.key === "g" && !event.shiftKey) pendingUntil = event.timeStamp + SEQUENCE_MS
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [entries, navigate])
}
