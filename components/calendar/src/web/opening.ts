/**
 * What the calendar's page opens on, shared by the page and the reads its web module names ahead
 * of it (`web.tsx`): the view, the days it shows and the requests that fill them, which must be
 * exactly those the page then makes (`screen.tsx`).
 */
import { todayIn } from "./dates.ts"
import { dueRange, fetchRange, viewDays } from "./model.ts"
import { calendarPrefs } from "./prefs.ts"
import { type CalendarView, isCalendarView, parseCalendarSearch } from "./search.ts"

/** The view last picked on this device. */
export const VIEW_KEY = "audit.calendar.view"
/** The calendar the last new event went into on this device: the next one starts there. */
export const LAST_CALENDAR_KEY = "audit.calendar.lastCalendar"

export const remembered = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Storage blocked: the choice holds for this visit.
  }
}

const isPhone = () => matchMedia("(max-width: 639px)").matches

/** The view the address asks for, else the one last picked here, else agenda on a phone and week. */
export const openingView = (asked: CalendarView | undefined): CalendarView => {
  if (asked !== undefined) return asked
  const kept = remembered(VIEW_KEY)
  return isCalendarView(kept) ? kept : isPhone() ? "agenda" : "week"
}

/**
 * The events and due tasks the page at `search` reads first, in `timeZone`. A project's calendar
 * names none: which project it is comes from the calendars, read first.
 */
export const openingReads = (search: URLSearchParams, timeZone: string): ReadonlyArray<string> => {
  const asked = parseCalendarSearch(Object.fromEntries(search))
  if (asked.project !== undefined) return []
  const range = viewDays(openingView(asked.view), asked.date ?? todayIn(timeZone))
  const events = fetchRange(range.first, range.count, timeZone)
  const dues = dueRange(range.first, range.count)
  return [
    `/events?${new URLSearchParams({ from: events.from, to: events.to })}`,
    ...(calendarPrefs.get().showTasks
      ? [`/tasks?${new URLSearchParams({ from: dues.from, to: dues.to })}`]
      : []),
  ]
}
