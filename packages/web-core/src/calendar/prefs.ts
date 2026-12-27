import { createStore, type Readable } from "../store.ts"

/**
 * Per-browser calendar view preferences: which calendars are hidden and whether the task due
 * overlay is shown. Persisted in localStorage so they survive reloads.
 */
const HIDDEN_KEY = "audit.calendar.hidden"
const TASKS_KEY = "audit.calendar.tasks"

export interface CalendarPrefs {
  readonly hidden: ReadonlySet<string>
  readonly showTasks: boolean
}

const read = (): CalendarPrefs => {
  let hidden: ReadonlySet<string> = new Set()
  let showTasks = true
  try {
    const raw = localStorage.getItem(HIDDEN_KEY)
    const parsed: unknown = raw === null ? [] : JSON.parse(raw)
    if (Array.isArray(parsed)) {
      hidden = new Set(parsed.filter((id): id is string => typeof id === "string"))
    }
    showTasks = localStorage.getItem(TASKS_KEY) !== "false"
  } catch {
    // Storage unavailable or corrupt: fall back to defaults.
  }
  return { hidden, showTasks }
}

const current = createStore<CalendarPrefs>(read())

export const calendarPrefs: Readable<CalendarPrefs> = current

const write = (next: CalendarPrefs) => {
  current.set(next)
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next.hidden]))
    localStorage.setItem(TASKS_KEY, String(next.showTasks))
  } catch {
    // Storage full or blocked: the preference still applies for this session.
  }
}

export const setCalendarVisible = (calendarId: string, visible: boolean): void => {
  const hidden = new Set(current.get().hidden)
  if (visible) hidden.delete(calendarId)
  else hidden.add(calendarId)
  write({ ...current.get(), hidden })
}

export const setShowTasks = (show: boolean): void => write({ ...current.get(), showTasks: show })
