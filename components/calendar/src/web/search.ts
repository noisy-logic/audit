export const CALENDAR_VIEWS = ["month", "week", "day", "agenda"] as const
export type CalendarView = (typeof CALENDAR_VIEWS)[number]

/**
 * The query of the calendar's page (`/x/calendar/`), as its items, notifications and the old
 * `/calendar` addresses open it. `new` opens the create dialog; `event` deep-links an event;
 * `date` (YYYY-MM-DD) is the day the calendar shows; `view` is month, week, day or agenda (absent:
 * week on wide screens, agenda on phones); `calendar` picks one calendar and `project` (an id, or
 * a project's key from `/p/<key>/calendar`) shows that project's calendar and tasks.
 */
export interface CalendarSearch {
  readonly new?: string | undefined
  readonly event?: string | undefined
  readonly date?: string | undefined
  readonly view?: CalendarView | undefined
  readonly calendar?: string | undefined
  readonly project?: string | undefined
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export const isCalendarView = (value: unknown): value is CalendarView =>
  typeof value === "string" && (CALENDAR_VIEWS as ReadonlyArray<string>).includes(value)

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined

/** Keeps only the calendar params that are well-formed; anything else is dropped. */
export function parseCalendarSearch(search: Record<string, unknown>): CalendarSearch {
  const result: {
    new?: string
    event?: string
    date?: string
    view?: CalendarView
    calendar?: string
    project?: string
  } = {}
  const created = search["new"]
  if (typeof created === "string") result.new = created
  const event = nonEmpty(search["event"])
  if (event !== undefined) result.event = event
  const date = search["date"]
  if (typeof date === "string" && DATE_PATTERN.test(date)) result.date = date
  const view = search["view"]
  if (isCalendarView(view)) result.view = view
  const calendar = nonEmpty(search["calendar"])
  if (calendar !== undefined) result.calendar = calendar
  const project = nonEmpty(search["project"])
  if (project !== undefined) result.project = project
  return result
}
