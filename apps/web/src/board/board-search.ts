import { DuePreset, dueWindow, type ListTasksQuery } from "@audit/domain/tasks/schema"
import { today } from "@audit/web-core/time"
import { validateBoardSearch } from "@audit/web-core/board/model"
import type { ListSort } from "@audit/web-core/tasks/mine"
import { parseCommentId, parseOpenTask } from "@audit/web-core/tasks/search"

/**
 * The board's address: its filters (`ListTasksQuery`, shareable as pills), `task`, the number of
 * the task open in the side panel, `comment`, a comment of it to bring into view, `new=task`, a
 * request to open "New task", `view`, the saved view the filters came from, and `board`, one of
 * the project's other boards.
 */
export type BoardSearch = ListTasksQuery & {
  readonly board?: string
  readonly task?: number
  readonly comment?: string
  readonly new?: "task"
  readonly view?: string
}

export const validateSearch = (search: Record<string, unknown>): BoardSearch => {
  const task = parseOpenTask(search["task"])
  const comment = parseCommentId(search["comment"])
  const view = search["view"]
  const board = search["board"]
  return {
    ...validateBoardSearch(search),
    ...(typeof board === "string" && board !== "" ? { board } : {}),
    ...(task === undefined ? {} : { task }),
    ...(task === undefined || comment === undefined ? {} : { comment }),
    ...(search["new"] === "task" ? { new: "task" as const } : {}),
    ...(typeof view === "string" && view !== "" ? { view } : {}),
  }
}

/** Keys of the address to change; `undefined` removes a key. */
export type SearchPatch = Partial<Record<keyof BoardSearch, unknown>>

/** Changes the board's address by a patch, replacing the history entry when `replace`. */
export type UpdateSearch = (patch: SearchPatch, replace?: boolean) => void

/** The address with `patch` merged. */
export const patched = (search: BoardSearch, patch: SearchPatch) => {
  const next: Record<string, unknown> = { ...search }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  return next as BoardSearch
}

/** The filters alone: what the board asks the server for. */
export const filtersOf = ({
  board: _board,
  task: _task,
  comment: _comment,
  new: _new,
  view: _view,
  sort: _sort,
  sortDir: _sortDir,
  groupBy: _groupBy,
  ...filters
}: BoardSearch): ListTasksQuery => filters

/** The task list's order unless the address names one: the board's. */
export const listOrderOf = (search: BoardSearch): ListSort => ({
  sort: search.sort ?? "position",
  dir: search.sortDir ?? "asc",
})

/**
 * The due preset the filters ask for: `due`, or (an address or view from before presets were
 * kept) bounds that are exactly today's preset.
 */
export const duePresetOf = (query: ListTasksQuery, now: Date = new Date()): DuePreset | undefined =>
  query.due ??
  DuePreset.literals.find((preset) => {
    if (preset === "none") return false
    const range = dueWindow(preset, today(now))
    return range.dueAfter === query.dueAfter && range.dueBefore === query.dueBefore
  })
