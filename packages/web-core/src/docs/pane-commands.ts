import { useEffect } from "react"
import type { DocId } from "@audit/domain/ids"

/**
 * Commands the workspace sends to the pane showing a doc (from a shortcut pressed anywhere in the
 * workspace, or a menu outside the pane): open find or find-and-replace, focus the inline title, or
 * focus the note itself.
 */
export type PaneCommand = "find" | "replace" | "title" | "focus"

/** Runs a command; `false` when the pane cannot take it yet (its editor is still loading). */
type Handler = (command: PaneCommand) => boolean

const handlers = new Map<DocId, Set<Handler>>()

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

/**
 * Sends `command` once a pane showing `docId` can take it, as for a doc just opened, whose pane
 * mounts on a later frame. Gives up after a while, or when `command` is requested for another doc.
 */
let pending = 0
export const requestPaneCommand = (docId: DocId, command: PaneCommand): void => {
  const request = ++pending
  let frames = 0
  const attempt = () => {
    if (request !== pending || sendPaneCommand(docId, command)) return
    if (++frames < RETRY_FRAMES) requestAnimationFrame(attempt)
  }
  requestAnimationFrame(attempt)
}

/** Runs `handler` for the commands sent to `docId` while the calling pane is mounted. */
export const usePaneCommands = (docId: DocId, handler: Handler) => {
  useEffect(() => {
    const set = handlers.get(docId) ?? new Set<Handler>()
    set.add(handler)
    handlers.set(docId, set)
    return () => {
      set.delete(handler)
      if (set.size === 0) handlers.delete(docId)
    }
  }, [docId, handler])
}
