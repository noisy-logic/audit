import { isStrayTyping, registerShortcut } from "../shortcuts/keys.ts"

/** A board shortcut's action by key (`KeyboardEvent.key`). */
export type ShortcutHandlers = Readonly<Record<string, () => void>>

const isTypingTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return true
  return target.closest('[role="dialog"], [role="listbox"], [role="menu"]') !== null
}

/**
 * Single-key board shortcuts, disabled while typing or inside dialogs and menus. Unlike the
 * app's other single keys they repeat while held, so `j` and `k` walk the cards. Returns the
 * function that removes them.
 */
export const registerBoardShortcuts = (handlers: ShortcutHandlers): (() => void) =>
  registerShortcut({
    keys: Object.keys(handlers),
    blocked: (event) =>
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      isStrayTyping(event) ||
      isTypingTarget(event.target),
    run: (event) => {
      const handler = handlers[event.key]
      if (handler === undefined) return
      event.preventDefault()
      handler()
    },
  })
