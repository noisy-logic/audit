/**
 * The app's keyboard shortcuts: one `keydown` listener on the window per phase, and the bindings
 * the shell and the open views register while they are shown (their scope: a view's shortcuts go
 * with it).
 *
 * Keyboard layouts: a plain key is matched by the character it types (`KeyboardEvent.key`), so
 * `g d` and `/` follow what the keycap says on any layout. A chord with Ctrl or ⌘ is matched by
 * its physical key (`KeyboardEvent.code`) unless it names a `key`: with Shift or Alt held the
 * typed character changes (`⌥D` types `∂` on a Mac), the key's place does not.
 */

import { createStore, type Store } from "../store.ts"

/** How long after the first key of a sequence the next one still counts. */
export const SEQUENCE_MS = 1500

const SINGLE_KEYS_KEY = "audit.shortcuts.singleKey"

const storedSingleKeys = (): boolean => {
  try {
    return localStorage.getItem(SINGLE_KEYS_KEY) !== "false"
  } catch {
    return true
  }
}

/**
 * Whether shortcuts of a single character (`/`, `?`, `g p`, `n`, a board's letters) run, on this
 * device (WCAG 2.1.4). Off, only chords and the keys a widget uses (arrows, Enter, Space, Escape)
 * stay.
 */
export const singleKeyShortcuts: Store<boolean> = createStore(storedSingleKeys())
singleKeyShortcuts.subscribe(() => {
  try {
    localStorage.setItem(SINGLE_KEYS_KEY, String(singleKeyShortcuts.get()))
  } catch {
    // Storage disabled: the choice lasts for this page only.
  }
})

/** A key that types a character, Space aside: what the switch above turns off. */
export const isCharacterKey = (event: KeyboardEvent): boolean =>
  event.key.length === 1 && event.key !== " "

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

/** Where text is typed. */
const FIELD = "input, textarea, select, [contenteditable]:not([contenteditable='false'])"

/**
 * How long after a key typed in a field a key on the bare page still counts as the same typing,
 * when that field went away under it.
 */
const TYPING_GAP_MS = 1000

/** The field the last key was typed in, when; `lost` once it went away and typing went on. */
let typing: { readonly field: Element; at: number; lost: boolean } | undefined
/** Keys that reached the page only because the field they were typed for went away. */
const strayed = new WeakSet<KeyboardEvent>()

/**
 * Follows typing, before any shortcut sees the key. A field that is taken away while it has focus
 * (redrawn, hidden) leaves focus on `<body>`, and the next letters, meant for the field, would run
 * shortcuts there (`g p` leaves the page, `n` opens New task): keys that go on reaching the bare
 * page without a pause are typing, not shortcuts. A click ends it.
 */
const followTyping = (event: KeyboardEvent) => {
  if (MODIFIERS[event.key] === true) return
  const target = event.target
  if (target instanceof Element && target.closest(FIELD) !== null) {
    // Escape, Enter and Tab leave or close the field on purpose (the palette, a dialog): what is
    // pressed after them is meant for the page.
    typing =
      event.key === "Escape" || event.key === "Enter" || event.key === "Tab"
        ? undefined
        : { field: target, at: event.timeStamp, lost: false }
    return
  }
  const bare = target === document.body || target === document.documentElement
  const going =
    typing !== undefined &&
    bare &&
    event.timeStamp - typing.at < TYPING_GAP_MS &&
    (typing.lost || !typing.field.isConnected || typing.field.getClientRects().length === 0)
  if (!going || typing === undefined) {
    typing = undefined
    return
  }
  typing.lost = true
  typing.at = event.timeStamp
  strayed.add(event)
}

const stopTyping = () => {
  typing = undefined
}

/** Whether `event` is typing that lost its field, not a shortcut (see `followTyping`). */
export const isStrayTyping = (event: KeyboardEvent): boolean => strayed.has(event)

/** Holds on pages waiting for the field the next keys are typed for (`holdTyping`). */
let holds = 0

/**
 * Typed characters run no shortcut until the returned release is called: the page shows where
 * the person pressed to type, and the field that takes the keys is not there yet (a doc's text
 * before its editor). Releasing twice releases once.
 */
export const holdTyping = (): (() => void) => {
  holds++
  let held = true
  return () => {
    if (held) holds--
    held = false
  }
}

/** A modal dialog that is open, not one playing its closing animation. */
const OPEN_MODAL = "[role='dialog'][aria-modal='true']:not([data-ending-style]):not([data-closed])"

/**
 * Whether a single-key shortcut must ignore `event`: a Ctrl, ⌘ or Alt chord, a repeat or IME
 * composition, an event something else handled, or focus in a field, an editor, a dialog or a
 * menu. A modal dialog that is open blocks shortcuts wherever focus is.
 */
export function isShortcutBlocked(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return true
  if (strayed.has(event)) return true
  if (event.ctrlKey || event.metaKey || event.altKey) return true
  if (holds > 0 && event.key.length === 1) return true
  const target = event.target
  if (target instanceof HTMLElement && target.isContentEditable) return true
  if (target instanceof Element && target.closest(TYPING_OR_POPUP) !== null) return true
  return document.querySelector(OPEN_MODAL) !== null
}

/** Ctrl (⌘ on Apple keyboards) with a key. Shift and Alt must match when given, else either way. */
export interface Chord {
  /** The physical key (`KeyD`), whatever the layout types there. */
  readonly code?: string
  /** The typed character, compared without case, when the layout's letter matters. */
  readonly key?: string
  readonly shift?: boolean
  readonly alt?: boolean
}

interface Common {
  /** Runs for a matching key; it calls `preventDefault` itself when it handled the key. */
  readonly run: (event: KeyboardEvent) => void
  /**
   * When the shortcut ignores a key. Defaults to `isShortcutBlocked` for plain keys and
   * sequences, and to never for chords.
   */
  readonly blocked?: (event: KeyboardEvent) => boolean
  /** Runs before the page's own handlers (capture phase), so they never also see the key. */
  readonly capture?: boolean
}

export type Shortcut = Common &
  (
    | {
        /** Any of these keys (`KeyboardEvent.key`), Shift allowed unless `shift` is `false`. */
        readonly keys: ReadonlyArray<string>
        readonly shift?: false
      }
    | {
        /**
         * Keys pressed one after another without Shift (`["g", "d"]`). The first arms the
         * sequence for `SEQUENCE_MS`; the next key is then taken by the sequences alone.
         */
        readonly sequence: ReadonlyArray<string>
      }
    | { readonly chord: Chord }
  )

/** Keys that only modify others: they neither run shortcuts nor end a pending sequence. */
const MODIFIERS: Readonly<Record<string, true>> = {
  Shift: true,
  Control: true,
  Alt: true,
  Meta: true,
  CapsLock: true,
}

const chordMatches = (chord: Chord, event: KeyboardEvent): boolean =>
  (event.ctrlKey || event.metaKey) &&
  (chord.shift === undefined || chord.shift === event.shiftKey) &&
  (chord.alt === undefined || chord.alt === event.altKey) &&
  (chord.code === undefined || chord.code === event.code) &&
  (chord.key === undefined || chord.key === event.key.toLowerCase())

/** The bindings of one phase and the sequence it has started. */
class Phase {
  readonly bindings: Array<Shortcut> = []
  private pending: { readonly keys: ReadonlyArray<string>; readonly until: number } | null = null

  readonly onKeyDown = (event: KeyboardEvent) => {
    if (MODIFIERS[event.key] === true) return
    const started = this.pending !== null && this.pending.until > event.timeStamp
    const prefix = started ? (this.pending?.keys ?? []) : null
    this.pending = null
    const charactersOff = !singleKeyShortcuts.get() && isCharacterKey(event)
    // A snapshot: a shortcut may register or remove others while running.
    for (const shortcut of this.bindings.slice()) {
      const isChord = "chord" in shortcut
      if (charactersOff && !isChord) continue
      if ((shortcut.blocked ?? (isChord ? () => false : isShortcutBlocked))(event)) continue
      if ("sequence" in shortcut) {
        if (event.shiftKey) continue
        const { sequence } = shortcut
        if (prefix !== null) {
          const finishes =
            sequence.length === prefix.length + 1 &&
            prefix.every((key, index) => key === sequence[index]) &&
            sequence.at(-1) === event.key
          if (finishes) {
            // Taken before the page's own handlers, so `g c` never also quick-adds a board card.
            event.preventDefault()
            event.stopPropagation()
            shortcut.run(event)
            return
          }
        } else if (sequence.length > 1 && sequence[0] === event.key) {
          this.pending = { keys: [event.key], until: event.timeStamp + SEQUENCE_MS }
        }
        continue
      }
      // The key after a sequence's first belongs to the sequences.
      if (prefix !== null && !event.shiftKey) continue
      if (isChord) {
        if (chordMatches(shortcut.chord, event)) shortcut.run(event)
      } else if (
        shortcut.keys.includes(event.key) &&
        !(shortcut.shift === false && event.shiftKey)
      ) {
        shortcut.run(event)
      }
    }
  }
}

const phases = { capture: new Phase(), bubble: new Phase() }
let following = false

/**
 * Registers `shortcut` until the returned function is called. Shortcuts of one phase run in the
 * order they were registered.
 */
export const registerShortcut = (shortcut: Shortcut): (() => void) => {
  const capture = shortcut.capture === true
  const phase = capture ? phases.capture : phases.bubble
  // First, and for good: it must see every key before a shortcut does.
  if (!following) {
    following = true
    window.addEventListener("keydown", followTyping, true)
    window.addEventListener("pointerdown", stopTyping, true)
  }
  if (phase.bindings.length === 0) window.addEventListener("keydown", phase.onKeyDown, capture)
  phase.bindings.push(shortcut)
  return () => {
    const index = phase.bindings.indexOf(shortcut)
    if (index === -1) return
    phase.bindings.splice(index, 1)
    if (phase.bindings.length === 0) {
      window.removeEventListener("keydown", phase.onKeyDown, capture)
    }
  }
}
