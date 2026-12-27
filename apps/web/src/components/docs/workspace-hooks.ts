import { useEffect, useMemo, useSyncExternalStore } from "react"
import type { DocId } from "@audit/domain/ids"
import { docFocus } from "@audit/web-core/docs/focus"
import { listenPaneCommands, type PaneCommandHandler } from "@audit/web-core/docs/pane-commands"
import {
  DEFAULT_LAYOUT,
  type WorkspaceLayout,
  workspaceLayoutOf,
} from "@audit/web-core/docs/workspace-layout"

/** Runs `handler` for the commands sent to `docId` while the calling pane is mounted. */
export const usePaneCommands = (docId: DocId, handler: PaneCommandHandler) => {
  useEffect(() => listenPaneCommands(docId, handler), [docId, handler])
}

export const useDocFocus = (): boolean =>
  useSyncExternalStore(docFocus.subscribe, docFocus.get, () => false)

/** The layout of `person`, re-rendering when it changes. */
export const useWorkspaceLayout = (person: string): WorkspaceLayout => {
  const layout = useMemo(() => workspaceLayoutOf(person), [person])
  return useSyncExternalStore(layout.subscribe, layout.get, () => DEFAULT_LAYOUT)
}
