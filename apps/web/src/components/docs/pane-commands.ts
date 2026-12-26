import { useEffect } from "react"
import type { DocId } from "@audit/domain/ids"

/**
 * Commands the workspace sends to the pane showing a doc (from a shortcut pressed anywhere in the
 * workspace, or a menu outside the pane): open find or find-and-replace, or focus the inline title.
 */
export type PaneCommand = "find" | "replace" | "title"

type Handler = (command: PaneCommand) => void

const handlers = new Map<DocId, Set<Handler>>()

/** Sends `command` to the panes showing `docId`; answers whether one took it. */
export const sendPaneCommand = (docId: DocId, command: PaneCommand): boolean => {
  const listening = handlers.get(docId)
  if (listening === undefined || listening.size === 0) return false
  for (const handler of listening) handler(command)
  return true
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
