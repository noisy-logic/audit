const collapsedKey = (boardId: string) => `audit.board.${boardId}.collapsed`

/** The board's collapsed columns, remembered per board on this device. */
export const readCollapsedColumns = (boardId: string): ReadonlySet<string> => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(collapsedKey(boardId)) ?? "[]")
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
): ReadonlySet<string> => {
  const next = new Set(readCollapsedColumns(boardId))
  if (collapsed) next.add(columnId)
  else next.delete(columnId)
  localStorage.setItem(collapsedKey(boardId), JSON.stringify([...next]))
  return next
}
