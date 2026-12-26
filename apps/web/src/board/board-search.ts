import type { ListTasksQuery } from "@audit/domain/tasks/schema"
import { validateBoardSearch } from "@audit/web-core/board/model"
import { parseCommentId, parseOpenTask } from "@audit/web-core/tasks/search"

/**
 * The board's address: its filters (`ListTasksQuery`, shareable as pills), `task`, the number of
 * the task open in the side panel, `comment`, a comment of it to bring into view, `new=task`, a
 * request to open "New task", and `view`, the saved view the filters came from.
 */
export type BoardSearch = ListTasksQuery & {
  readonly task?: number
  readonly comment?: string
  readonly new?: "task"
  readonly view?: string
}

export const validateSearch = (search: Record<string, unknown>): BoardSearch => {
  const task = parseOpenTask(search["task"])
  const comment = parseCommentId(search["comment"])
  const view = search["view"]
  return {
    ...validateBoardSearch(search),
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
  task: _task,
  comment: _comment,
  new: _new,
  view: _view,
  sort: _sort,
  sortDir: _sortDir,
  groupBy: _groupBy,
  ...filters
}: BoardSearch): ListTasksQuery => filters

/** `YYYY-MM-DD` of `date` in UTC, the calendar day due dates are stored on. */
const day = (date: Date) => date.toISOString().slice(0, 10)

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000)

export type DuePreset = "overdue" | "today" | "week"

/** The due-date range of a preset, as the server's `dueAfter` (inclusive) and `dueBefore`. */
export const dueRange = (
  preset: DuePreset,
  now: Date = new Date(),
): Pick<ListTasksQuery, "dueAfter" | "dueBefore"> => {
  const today = new Date(`${day(now)}T00:00:00Z`)
  switch (preset) {
    case "overdue":
      return { dueBefore: day(today) }
    case "today":
      return { dueAfter: day(today), dueBefore: day(addDays(today, 1)) }
    case "week":
      return { dueAfter: day(today), dueBefore: day(addDays(today, 7)) }
  }
}

/** The preset a query's due range is, if it is one. */
export const duePresetOf = (query: ListTasksQuery, now: Date = new Date()): DuePreset | undefined =>
  (["overdue", "today", "week"] as const).find((preset) => {
    const range = dueRange(preset, now)
    return range.dueAfter === query.dueAfter && range.dueBefore === query.dueBefore
  })
