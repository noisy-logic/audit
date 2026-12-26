export const CALENDAR_VIEWS = ["month", "week", "day", "agenda"] as const
export type CalendarView = (typeof CALENDAR_VIEWS)[number]

/**
 * Search params shared by the calendar routes. `new` opens the create dialog; `event` deep-links an
 * event; `date` (YYYY-MM-DD) is the day the calendar shows; `view` is month, week, day or agenda
 * (absent: week on wide screens, agenda on phones).
 */
export interface CalendarSearch {
  readonly new?: string | undefined
  readonly event?: string | undefined
  readonly date?: string | undefined
  readonly view?: CalendarView | undefined
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export const isCalendarView = (value: unknown): value is CalendarView =>
  typeof value === "string" && (CALENDAR_VIEWS as ReadonlyArray<string>).includes(value)

/** Keeps only the calendar params that are well-formed; anything else is dropped. */
export function parseCalendarSearch(search: Record<string, unknown>): CalendarSearch {
  const result: { new?: string; event?: string; date?: string; view?: CalendarView } = {}
  const created = search["new"]
  if (typeof created === "string") result.new = created
  const event = search["event"]
  if (typeof event === "string" && event !== "") result.event = event
  const date = search["date"]
  if (typeof date === "string" && DATE_PATTERN.test(date)) result.date = date
  const view = search["view"]
  if (isCalendarView(view)) result.view = view
  return result
}
