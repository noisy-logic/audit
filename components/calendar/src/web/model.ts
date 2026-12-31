import { shortTaskRef } from "@audit/component-sdk/refs"
import type { DueTask, EventOccurrence } from "../types.ts"
import {
  addDays,
  addMonths,
  allDayDate,
  allDayInstant,
  fromWall,
  isoWeekday,
  occurrenceKey,
  wallAt,
} from "./dates.ts"
import type { CalendarView } from "./search.ts"

export const MINUTES_PER_DAY = 24 * 60
/** Pointer positions snap to this many minutes when creating, moving or resizing. */
export const SNAP_MINUTES = 15

/** Colour of task due dates: the muted text colour, so tasks read apart from events. */
export const TASK_COLOR = "var(--fg-subtle)"

/**
 * One thing on the calendar: an event occurrence, a task's due date, or the tasks due on one day
 * folded into one entry (`due`), so a day with many does not push the events out of sight.
 */
export interface CalendarEntry {
  /** `occurrenceKey` for events, `task:<id>` for tasks, `due:<date>` for a day's folded tasks. */
  readonly id: string
  readonly kind: "event" | "task" | "due"
  readonly title: string
  readonly color: string
  /**
   * Drawn as a bar over its days: true all-day events, task due dates and timed events of 24 hours
   * or more. A shorter one that crosses midnight stays timed, a block on each day it touches.
   */
  readonly spansDays: boolean
  readonly allDay: boolean
  /** Local dates (`YYYY-MM-DD`), both inclusive. */
  readonly startDate: string
  readonly endDate: string
  /** Minutes after local midnight; 0 and 1440 for all-day entries. */
  readonly startMinute: number
  readonly endMinute: number
  readonly start: Date
  readonly end: Date
  readonly location: string
  readonly occurrence?: EventOccurrence
  readonly task?: {
    readonly item: DueTask
    readonly projectSlug: string
    readonly number: string
    /** Its name after the title: `#76` inside its own project, `engineering#76` where they mix. */
    readonly ref: string
  }
  /** The tasks a `due` entry folds, in the order of their refs. */
  readonly tasks?: ReadonlyArray<CalendarEntry>
}

/** Places an occurrence on the reader's calendar. */
export const eventEntry = (
  occurrence: EventOccurrence,
  timeZone: string,
  color: string,
): CalendarEntry => {
  const base = {
    id: occurrenceKey(occurrence),
    kind: "event" as const,
    title: occurrence.title,
    color,
    start: occurrence.startsAt,
    end: occurrence.endsAt,
    location: occurrence.location,
    occurrence,
  }
  if (occurrence.allDay) {
    const startDate = allDayDate(occurrence.startsAt)
    const last = addDays(allDayDate(occurrence.endsAt), -1)
    return {
      ...base,
      spansDays: true,
      allDay: true,
      startDate,
      endDate: last < startDate ? startDate : last,
      startMinute: 0,
      endMinute: MINUTES_PER_DAY,
    }
  }
  const start = wallAt(occurrence.startsAt.getTime(), timeZone)
  const endInstant =
    occurrence.endsAt.getTime() < occurrence.startsAt.getTime()
      ? occurrence.startsAt
      : occurrence.endsAt
  const end = wallAt(endInstant.getTime(), timeZone)
  const startDate = start.date
  let endDate = end.date
  let endMinute = end.hour * 60 + end.minute
  // Ending exactly at midnight ends the day before, at 24:00.
  if (endMinute === 0 && endDate > startDate) {
    endDate = addDays(endDate, -1)
    endMinute = MINUTES_PER_DAY
  }
  return {
    ...base,
    spansDays:
      endDate !== startDate &&
      endInstant.getTime() - occurrence.startsAt.getTime() >= MINUTES_PER_DAY * 60_000,
    allDay: false,
    startDate,
    endDate,
    startMinute: start.hour * 60 + start.minute,
    endMinute,
  }
}

/**
 * A task due date as a one-day entry on the day it is due. Due dates are days, stored as UTC
 * midnight (like all-day events), so the day is the same in every time zone, as the task shows it.
 * The title is the task's own; its ref comes after it, short inside `inProject` (the project's
 * calendar shows its own tasks), long where projects mix.
 */
export const taskEntry = (item: DueTask, projectSlug: string, inProject = false): CalendarEntry => {
  const date = allDayDate(item.dueAt)
  return {
    id: `task:${item.id}`,
    kind: "task",
    title: item.title,
    color: TASK_COLOR,
    spansDays: true,
    allDay: true,
    startDate: date,
    endDate: date,
    startMinute: 0,
    endMinute: MINUTES_PER_DAY,
    start: item.dueAt,
    end: item.dueAt,
    location: "",
    task: {
      item,
      projectSlug,
      number: String(item.number),
      ref: inProject || item.ref === null ? shortTaskRef(item.number) : item.ref,
    },
  }
}

/**
 * Folds the tasks due on one day into one `due` entry when there are two or more; one task stays
 * itself. Events are kept as they are and come first.
 */
export const foldDue = (entries: ReadonlyArray<CalendarEntry>): ReadonlyArray<CalendarEntry> => {
  const byDay = new Map<string, Array<CalendarEntry>>()
  const out: Array<CalendarEntry> = []
  for (const entry of entries) {
    if (entry.kind !== "task") {
      out.push(entry)
      continue
    }
    const day = byDay.get(entry.startDate)
    if (day === undefined) byDay.set(entry.startDate, [entry])
    else day.push(entry)
  }
  for (const [date, tasks] of byDay) {
    const first = tasks[0]
    if (first === undefined) continue
    if (tasks.length === 1) {
      out.push(first)
      continue
    }
    out.push({
      id: `due:${date}`,
      kind: "due",
      title: "",
      color: TASK_COLOR,
      spansDays: true,
      allDay: true,
      startDate: date,
      endDate: date,
      startMinute: 0,
      endMinute: MINUTES_PER_DAY,
      start: first.start,
      end: first.end,
      location: "",
      tasks: tasks.toSorted(
        (a, b) =>
          (a.task?.ref ?? "").localeCompare(b.task?.ref ?? "", undefined, { numeric: true }) ||
          a.title.localeCompare(b.title),
      ),
    })
  }
  return out
}

const mondayOf = (date: string) => addDays(date, 1 - isoWeekday(date))

/** Saturday and Sunday, drawn quieter. */
export const isWeekend = (date: string) => isoWeekday(date) >= 6

/**
 * The days a view shows around `anchor`: the first one and how many. A month shows the weeks that
 * hold its days, four to six of them, and no week wholly in the next month.
 */
export const viewDays = (
  view: CalendarView,
  anchor: string,
): { readonly first: string; readonly count: number } => {
  switch (view) {
    case "month": {
      const firstOfMonth = addMonths(anchor, 0)
      const first = mondayOf(firstOfMonth)
      const last = addDays(addMonths(anchor, 1), -1)
      const sunday = addDays(last, 7 - isoWeekday(last))
      return { first, count: (Date.parse(sunday) - Date.parse(first)) / 86_400_000 + 1 }
    }
    case "week":
      return { first: mondayOf(anchor), count: 7 }
    case "day":
      return { first: anchor, count: 1 }
    case "agenda":
      return { first: anchor, count: 30 }
  }
}

/** The anchor one step before (-1) or after (+1) in a view. */
export const stepAnchor = (view: CalendarView, anchor: string, direction: 1 | -1): string => {
  switch (view) {
    case "month":
      return addMonths(anchor, direction)
    case "week":
      return addDays(anchor, 7 * direction)
    case "day":
      return addDays(anchor, direction)
    case "agenda":
      return addDays(anchor, 30 * direction)
  }
}

/** The days from `first`, `count` of them. */
export const daysFrom = (first: string, count: number): ReadonlyArray<string> =>
  Array.from({ length: count }, (_, index) => addDays(first, index))

/** Instants bounding the local days `[first, first + count)` in a time zone, as ISO strings. */
export const fetchRange = (
  first: string,
  count: number,
  timeZone: string,
): { readonly from: string; readonly to: string } => ({
  from: (fromWall(first, "00:00", timeZone) ?? new Date()).toISOString(),
  to: (fromWall(addDays(first, count), "00:00", timeZone) ?? new Date()).toISOString(),
})

/**
 * The due instants of the days `[first, first + count)`, for the tasks query: due dates are stored
 * as UTC midnight, so the reader's time zone must not move the window off their days.
 */
export const dueRange = (
  first: string,
  count: number,
): { readonly from: string; readonly to: string } => ({
  from: allDayInstant(first).toISOString(),
  to: allDayInstant(addDays(first, count)).toISOString(),
})

/** The due date of a task entry moved by whole days, stored as UTC midnight of the new day. */
export const shiftedDue = (entry: CalendarEntry, days: number): Date =>
  allDayInstant(addDays(entry.startDate, days))

/** Whether an entry touches a local day. */
export const onDay = (entry: CalendarEntry, date: string) =>
  entry.startDate <= date && entry.endDate >= date

/**
 * The part of a timed entry on one local day, as its block there is drawn: from midnight on the
 * days after its first, to midnight on the days before its last. `undefined` off its days.
 */
export const daySegment = (entry: CalendarEntry, date: string): CalendarEntry | undefined => {
  if (!onDay(entry, date)) return undefined
  if (entry.startDate === entry.endDate) return entry
  return {
    ...entry,
    startMinute: date === entry.startDate ? entry.startMinute : 0,
    endMinute: date === entry.endDate ? entry.endMinute : MINUTES_PER_DAY,
  }
}

export interface PlacedTimed {
  readonly entry: CalendarEntry
  /** Column inside its cluster of overlapping entries, and how many columns the cluster has. */
  readonly column: number
  readonly columns: number
  /** Columns it covers from its own: the ones to its right that are free while it lasts. */
  readonly span: number
}

/**
 * Lays out one day's timed entries: overlapping entries share the width in columns, each taking the
 * first column free at its start, and widening over the columns to its right that nothing uses
 * while it lasts (a crowded morning keeps its titles readable). Entries shorter than `minMinutes`
 * count as that long, so short events that are drawn taller do not overlap.
 */
export const layoutDay = (
  entries: ReadonlyArray<CalendarEntry>,
  minMinutes = 20,
): ReadonlyArray<PlacedTimed> => {
  const sorted = entries.toSorted(
    (a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute,
  )
  const placed: Array<{ entry: CalendarEntry; column: number; cluster: number; end: number }> = []
  const clusterColumns: number[] = []
  let columnEnds: number[] = []
  let clusterEnd = -1
  let cluster = -1
  for (const entry of sorted) {
    const end = Math.max(entry.endMinute, entry.startMinute + minMinutes)
    if (entry.startMinute >= clusterEnd) {
      cluster += 1
      clusterColumns.push(0)
      columnEnds = []
    }
    let column = columnEnds.findIndex((columnEnd) => columnEnd <= entry.startMinute)
    if (column === -1) {
      column = columnEnds.length
      columnEnds.push(end)
    } else {
      columnEnds[column] = end
    }
    clusterEnd = Math.max(clusterEnd, end)
    clusterColumns[cluster] = Math.max(clusterColumns[cluster] ?? 0, column + 1)
    placed.push({ entry, column, cluster, end })
  }
  return placed.map((item) => {
    const columns = clusterColumns[item.cluster] ?? 1
    let span = 1
    while (
      item.column + span < columns &&
      !placed.some(
        (other) =>
          other.cluster === item.cluster &&
          other.column === item.column + span &&
          other.entry.startMinute < item.end &&
          item.entry.startMinute < other.end,
      )
    )
      span += 1
    return { entry: item.entry, column: item.column, columns, span }
  })
}

export interface PlacedSpan {
  readonly entry: CalendarEntry
  /** First column (0-based) and how many columns the bar covers in this row of days. */
  readonly column: number
  readonly span: number
  readonly lane: number
  /** The entry goes on before or after this row. */
  readonly continuesBefore: boolean
  readonly continuesAfter: boolean
}

/**
 * Lays out entries over a row of consecutive days (a week): each becomes one bar from its first to
 * its last day in the row, in the first lane where it overlaps no other bar. Tasks go first: they
 * are one bar a day at most (`foldDue`), so they take the top lane of their days, and a busy day
 * never hides its deadlines behind "+N more". Then longer bars, then all-day before timed, then
 * by start.
 */
export const layoutSpans = (
  entries: ReadonlyArray<CalendarEntry>,
  days: ReadonlyArray<string>,
): ReadonlyArray<PlacedSpan> => {
  const first = days[0]
  const last = days.at(-1)
  if (first === undefined || last === undefined) return []
  const inRow = entries
    .filter((entry) => entry.startDate <= last && entry.endDate >= first)
    .map((entry) => {
      const from = entry.startDate < first ? first : entry.startDate
      const to = entry.endDate > last ? last : entry.endDate
      const column = days.indexOf(from)
      return { entry, column, span: days.indexOf(to) - column + 1 }
    })
    .toSorted(
      (a, b) =>
        Number(a.entry.kind === "event") - Number(b.entry.kind === "event") ||
        a.column - b.column ||
        b.span - a.span ||
        Number(!a.entry.allDay) - Number(!b.entry.allDay) ||
        a.entry.start.getTime() - b.entry.start.getTime(),
    )
  const lanes: number[][] = []
  return inRow.map(({ entry, column, span }) => {
    let lane = lanes.findIndex((taken) =>
      taken.every((used) => used < column || used >= column + span),
    )
    if (lane === -1) {
      lane = lanes.length
      lanes.push([])
    }
    for (let offset = 0; offset < span; offset += 1) lanes[lane]?.push(column + offset)
    return {
      entry,
      column,
      span,
      lane,
      continuesBefore: entry.startDate < first,
      continuesAfter: entry.endDate > last,
    }
  })
}

/** Minutes after midnight, snapped down to `SNAP_MINUTES` and kept within the day. */
export const snapMinute = (minute: number) =>
  Math.min(MINUTES_PER_DAY, Math.max(0, Math.floor(minute / SNAP_MINUTES) * SNAP_MINUTES))

/** The instant of a local date plus minutes after its midnight (24:00 is the next midnight). */
export const instantAt = (date: string, minute: number, timeZone: string): Date | undefined => {
  const day = minute >= MINUTES_PER_DAY ? addDays(date, 1) : date
  const within = minute >= MINUTES_PER_DAY ? 0 : minute
  const time = `${String(Math.floor(within / 60)).padStart(2, "0")}:${String(within % 60).padStart(2, "0")}`
  return fromWall(day, time, timeZone)
}

/** Minutes a new event's start rounds up to: the next full hour. */
const NEW_EVENT_STEP = 60

/**
 * Where a new event starts: on the day in view, at the next full hour of the person's day when
 * that day is today, else at 9:00, in `timezone` (the person's).
 */
export const newEventStart = (day: string, now: number, timezone: string): Date => {
  const wall = wallAt(now, timezone)
  if (wall.date !== day) return fromWall(day, "09:00", timezone) ?? new Date(now)
  const minute = (Math.floor((wall.hour * 60 + wall.minute) / NEW_EVENT_STEP) + 1) * NEW_EVENT_STEP
  return instantAt(day, minute, timezone) ?? new Date(now)
}
