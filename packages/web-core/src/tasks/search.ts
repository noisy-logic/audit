import { Result, Schema } from "effect"
import { ListTasksQuery, TaskFilter, type TaskCard } from "@audit/domain/tasks/schema"

/** Keys that hold plain strings; TanStack's default search parser turns "123" into a number. */
const STRING_KEYS = ["assigneeId", "labelId", "tag", "dueAfter", "dueBefore", "text"] as const

/**
 * Normalizes raw URL search params into a `ListTasksQuery`. Empty values are dropped and any
 * shape that fails validation falls back to no filters, so a hand-edited URL never breaks the page.
 */
export function parseTaskSearch(search: Record<string, unknown>): ListTasksQuery {
  const normalized: Record<string, unknown> = {}
  for (const key of STRING_KEYS) {
    const value = search[key]
    const text = typeof value === "string" ? value : typeof value === "number" ? String(value) : ""
    if (text.trim() !== "") normalized[key] = text.trim()
  }
  for (const key of ["priority", "category", "sort", "sortDir", "groupBy"] as const) {
    const value = search[key]
    if (typeof value === "string" && value !== "") normalized[key] = value
  }
  if (search.mentionsMe === true || search.mentionsMe === "true") normalized.mentionsMe = true
  for (const flag of [true, false]) {
    if (search.completed === flag || search.completed === String(flag)) normalized.completed = flag
  }
  const decoded = Schema.decodeUnknownResult(ListTasksQuery)(normalized)
  return Result.isSuccess(decoded) ? decoded.success : {}
}

/** A change to the task search params; `undefined` removes a key. */
export type TaskSearchPatch = Partial<Record<keyof ListTasksQuery, unknown>>

/** Clears every filter key; sort and grouping are view settings and survive "Clear filters". */
export const CLEARED_FILTERS: TaskSearchPatch = {
  text: undefined,
  priority: undefined,
  category: undefined,
  labelId: undefined,
  assigneeId: undefined,
  tag: undefined,
  dueAfter: undefined,
  dueBefore: undefined,
  mentionsMe: undefined,
  completed: undefined,
}

/** The priorities in the order the filter offers them, most urgent first. */
export const PRIORITY_ORDER = ["urgent", "high", "medium", "low", "none"] as const

/** The column categories in the order the filter offers them, as work flows. */
export const CATEGORY_ORDER = ["backlog", "todo", "in_progress", "done", "canceled"] as const

/** Merges a patch into the current search; `undefined` removes a key. */
export function withTaskSearch(current: ListTasksQuery, patch: TaskSearchPatch): ListTasksQuery {
  return parseTaskSearch({ ...current, ...patch })
}

/** Number of filter fields in use (sort and grouping are not filters). */
export function countActiveFilters(query: ListTasksQuery): number {
  return [
    query.assigneeId,
    query.labelId,
    query.tag,
    query.priority,
    query.category,
    query.dueAfter,
    query.dueBefore,
    query.text,
    query.mentionsMe,
    query.completed,
  ].filter((value) => value !== undefined).length
}

/** The filter part of a query (no sort or grouping), e.g. for the calendar endpoint. */
export function filterOf(query: ListTasksQuery): TaskFilter {
  const decoded = Schema.decodeUnknownResult(TaskFilter)(query)
  return Result.isSuccess(decoded) ? decoded.success : {}
}

/** The `task` search param of board and list: the number of the task open in the side panel. */
export const parseOpenTask = (value: unknown): number | undefined => {
  const number =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN
  return Number.isInteger(number) && number > 0 ? number : undefined
}

/** `comment` in a task URL: the comment to scroll to and highlight (from the inbox or a link). */
export const parseCommentId = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined

/**
 * Start of a `YYYY-MM-DD` day as the server reads the date filters: UTC midnight, the instant due
 * dates are stored at, so a task due that day is on that day in every time zone.
 */
// Same instant as `allDayInstant`, written here so the app shell does not load lib/calendar.
const dayStart = (day: string) => new Date(`${day}T00:00:00Z`).getTime()

/**
 * The list's filters, applied in the browser where an endpoint returns every task at once (My
 * tasks), so the same tasks show as the server's filters would give.
 */
export function matchesTaskQuery(task: TaskCard, query: ListTasksQuery): boolean {
  const text = query.text?.toLowerCase()
  if (
    text !== undefined &&
    !task.title.toLowerCase().includes(text) &&
    !task.key.toLowerCase().includes(text)
  ) {
    return false
  }
  if (query.priority !== undefined && task.priority !== query.priority) return false
  if (query.category !== undefined && task.columnCategory !== query.category) return false
  const tag = query.tag
  if (tag !== undefined && !task.tags.some((path) => path === tag || path.startsWith(`${tag}/`))) {
    return false
  }
  const due = task.dueAt?.getTime()
  if (query.dueAfter !== undefined && (due === undefined || due < dayStart(query.dueAfter))) {
    return false
  }
  if (query.dueBefore !== undefined && (due === undefined || due >= dayStart(query.dueBefore))) {
    return false
  }
  return true
}
