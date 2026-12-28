import type { DocId } from "@audit/domain/ids"

/**
 * Commands the workspace sends to the pane showing a doc (from a shortcut pressed anywhere in the
 * workspace, or a menu outside the pane): open find or find-and-replace, focus the inline title, or
 * focus the note itself.
 */
export type PaneCommand = "find" | "replace" | "title" | "focus"

/** Runs a command; `false` when the pane cannot take it yet (its editor is still loading). */
export type PaneCommandHandler = (command: PaneCommand) => boolean

const handlers = new Map<DocId, Set<PaneCommandHandler>>()

/** Sends `command` to the panes showing `docId`; answers whether one took it. */
export const sendPaneCommand = (docId: DocId, command: PaneCommand): boolean => {
  const listening = handlers.get(docId)
  if (listening === undefined) return false
  let taken = false
  for (const handler of listening) taken = handler(command) || taken
  return taken
}

/** About two seconds of frames: long enough for a pane to mount and its editor to load. */
const RETRY_FRAMES = 120

/** Keys that go somewhere else; a letter typed while the note loads is meant for the note. */
const movesOn = (event: KeyboardEvent) =>
  !event.repeat &&
  event.key.length > 1 &&
  !["Enter", "Shift", "Control", "Alt", "Meta"].includes(event.key)

/**
 * Sends `command` once a pane showing `docId` can take it, as for a doc just opened, whose pane
 * mounts on a later frame. Gives up after a while, when `command` is requested for another doc, or
 * when the person has moved on (a press elsewhere, Tab, an arrow): focus coming late would take the
 * next key into the note.
 */
let pending = 0
export const requestPaneCommand = (docId: DocId, command: PaneCommand): void => {
  const request = ++pending
  let frames = 0
  const stop = () => {
    document.removeEventListener("pointerdown", moved, true)
    document.removeEventListener("keydown", moved, true)
  }
  const moved = (event: Event) => {
    if (event instanceof KeyboardEvent && !movesOn(event)) return
    if (request === pending) pending += 1
    stop()
  }
  const attempt = () => {
    if (request !== pending || sendPaneCommand(docId, command)) return stop()
    if (++frames < RETRY_FRAMES) requestAnimationFrame(attempt)
    else stop()
  }
  document.addEventListener("pointerdown", moved, true)
  document.addEventListener("keydown", moved, true)
  requestAnimationFrame(attempt)
}

/** Runs `handler` for the commands sent to `docId` until the returned function is called. */
export const listenPaneCommands = (docId: DocId, handler: PaneCommandHandler): (() => void) => {
  const set = handlers.get(docId) ?? new Set<PaneCommandHandler>()
  set.add(handler)
  handlers.set(docId, set)
  return () => {
    set.delete(handler)
    if (set.size === 0) handlers.delete(docId)
  }
}
