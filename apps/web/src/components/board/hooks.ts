import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { readCollapsedColumns, writeCollapsedColumn } from "@audit/web-core/board/collapsed"
import { registerBoardShortcuts, type ShortcutHandlers } from "@audit/web-core/board/shortcuts"
import { reducedMotion } from "@audit/web-core/reduced-motion"

/** Single-key board shortcuts (`registerBoardShortcuts`) while the board is shown. */
export const useBoardShortcuts = (handlers: ShortcutHandlers) => {
  useEffect(() => registerBoardShortcuts(handlers), [handlers])
}

export const useReducedMotion = () =>
  useSyncExternalStore(reducedMotion.subscribe, reducedMotion.get, () => false)

/** The board's collapsed columns, remembered per board on this device. */
export const useCollapsedColumns = (
  boardId: string,
): readonly [ReadonlySet<string>, (columnId: string, collapsed: boolean) => void] => {
  const [state, setState] = useState(() => ({ boardId, ids: readCollapsedColumns(boardId) }))
  const ids = state.boardId === boardId ? state.ids : readCollapsedColumns(boardId)
  const set = useCallback(
    (columnId: string, collapsed: boolean) =>
      setState(() => ({ boardId, ids: writeCollapsedColumn(boardId, columnId, collapsed) })),
    [boardId],
  )
  return [ids, set]
}
