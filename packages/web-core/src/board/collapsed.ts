const collapsedKey = (boardId: string) => `audit.board.${boardId}.collapsed`

/**
 * The board's collapsed columns, remembered per board on this device; `folded` until the person
 * folds or opens one there.
 */
export const readCollapsedColumns = (
  boardId: string,
  folded: ReadonlyArray<string> = [],
): ReadonlySet<string> => {
  try {
    const stored = localStorage.getItem(collapsedKey(boardId))
    const parsed: unknown = stored === null ? folded : JSON.parse(stored)
    return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [])
  } catch {
    return new Set()
  }
}

/** Collapses or expands one column of the board; returns the columns now collapsed. */
export const writeCollapsedColumn = (
  boardId: string,
  columnId: string,
  collapsed: boolean,
  folded: ReadonlyArray<string> = [],
): ReadonlySet<string> => {
  const next = new Set(readCollapsedColumns(boardId, folded))
  if (collapsed) next.add(columnId)
  else next.delete(columnId)
  localStorage.setItem(collapsedKey(boardId), JSON.stringify([...next]))
  return next
}
