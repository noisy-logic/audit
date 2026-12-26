import type {
  BoardCardState,
  BoardColumnPage,
  BoardView,
  TaskCard,
} from "@audit/domain/tasks/schema"

/** The server's order within a column: position, then id. */
const byPlace = (a: TaskCard, b: TaskCard) =>
  a.position < b.position
    ? -1
    : a.position > b.position
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0

/**
 * Puts one task into a cached board view as the server now shows it under the view's filters.
 * The card leaves the column it was in; it joins its column when it falls among the cards loaded
 * there (past them, the column's next page brings it); every column takes the server's count.
 * Columns that do not change keep their object, so the board redraws only what changed. An answer
 * older than the card the view holds changes nothing.
 */
export const applyBoardCard = (
  view: BoardView,
  taskId: string,
  state: BoardCardState,
): BoardView => {
  const card = state.card
  const counts = new Map<string, number>(state.counts.map((row) => [row.columnId, row.taskCount]))
  for (const column of view.columns) {
    const held = column.tasks.find((task) => task.id === taskId)
    if (held !== undefined && card !== null && held.version > card.version) return view
  }
  let changed = false
  const columns = view.columns.map((column) => {
    const at = column.tasks.findIndex((task) => task.id === taskId)
    // The last loaded card, the old copy of this one included: the next page starts after it.
    const edge = column.tasks.at(-1)
    const joining =
      card !== null &&
      card.columnId === column.id &&
      (column.nextCursor === null || (edge !== undefined && byPlace(card, edge) <= 0))
        ? card
        : null
    const taskCount = counts.get(column.id) ?? 0
    if (at < 0 && joining === null && taskCount === column.taskCount) return column
    const others = at < 0 ? column.tasks : column.tasks.toSpliced(at, 1)
    const tasks =
      joining === null
        ? others
        : at >= 0 && column.tasks[at]?.position === joining.position
          ? column.tasks.with(at, joining)
          : [...others, joining].toSorted(byPlace)
    changed = true
    return {
      ...column,
      tasks,
      taskCount,
      overWipLimit: column.wipLimit !== null && taskCount > column.wipLimit,
    }
  })
  return changed ? { ...view, columns } : view
}

/**
 * Appends a further page to one column of a cached board view. A card already in the view, in any
 * column (placed there by a move, an update or a realtime event after the first page loaded), is
 * not added again; the column's `taskCount` already counts it, so counts are left alone.
 */
export const appendColumnPage = (
  view: BoardView,
  columnId: string,
  page: BoardColumnPage,
): BoardView => {
  const shown = new Set(view.columns.flatMap((column) => column.tasks.map((task) => task.id)))
  const added = page.tasks.filter((task) => !shown.has(task.id))
  return {
    ...view,
    columns: view.columns.map((column) =>
      column.id !== columnId
        ? column
        : {
            ...column,
            tasks: [...column.tasks, ...added].toSorted((a, b) =>
              a.position < b.position ? -1 : a.position > b.position ? 1 : 0,
            ),
            nextCursor: page.nextCursor,
          },
    ),
  }
}
