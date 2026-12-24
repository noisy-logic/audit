import { Temporal } from "temporal-polyfill"
import type { EventOccurrence } from "@audit/domain/calendar/schema"
import type { CalendarItem as DueItem } from "@audit/domain/tasks/schema"
import { addDays, allDayDate, allDayInstant, fromWall, occurrenceKey } from "../../lib/calendar.ts"
import type { CalendarView } from "./calendar-search.ts"

export const MINUTES_PER_DAY = 24 * 60
/** Pointer positions snap to this many minutes when creating, moving or resizing. */
export const SNAP_MINUTES = 15

/** Colour of task due dates: the muted text colour, so tasks read apart from events. */
export const TASK_COLOR = "var(--fg-muted)"

/** One thing on the calendar: an event occurrence or a task's due date. */
export interface CalendarEntry {
  /** `occurrenceKey` for events, `task:<id>` for tasks. */
  readonly id: string
  readonly kind: "event" | "task"
  readonly title: string
  readonly color: string
  /** True all-day events, task due dates and timed events that cross midnight. */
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
    readonly item: DueItem
    readonly projectKey: string
    readonly number: string
  }
}

const zoned = (instant: Date, timeZone: string) =>
  Temporal.Instant.fromEpochMilliseconds(instant.getTime()).toZonedDateTimeISO(timeZone)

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
  const start = zoned(occurrence.startsAt, timeZone)
  const endInstant =
    occurrence.endsAt.getTime() < occurrence.startsAt.getTime()
      ? occurrence.startsAt
      : occurrence.endsAt
  const end = zoned(endInstant, timeZone)
  const startDate = start.toPlainDate().toString()
  let endDate = end.toPlainDate().toString()
  let endMinute = end.hour * 60 + end.minute
  // Ending exactly at midnight ends the day before, at 24:00.
  if (endMinute === 0 && endDate > startDate) {
    endDate = addDays(endDate, -1)
    endMinute = MINUTES_PER_DAY
  }
  return {
    ...base,
    spansDays: endDate !== startDate,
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
 */
export const taskEntry = (item: DueItem, projectKey: string): CalendarEntry => {
  const date = allDayDate(item.dueAt)
  return {
    id: `task:${item.id}`,
    kind: "task",
    title: `${item.key} ${item.title}`,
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
    task: { item, projectKey, number: item.key.slice(item.key.lastIndexOf("-") + 1) },
  }
}

const mondayOf = (date: string) => addDays(date, 1 - Temporal.PlainDate.from(date).dayOfWeek)

/** The days a view shows around `anchor`: the first one and how many. */
export const viewDays = (
  view: CalendarView,
  anchor: string,
): { readonly first: string; readonly count: number } => {
  switch (view) {
    case "month": {
      const first = Temporal.PlainDate.from(anchor).with({ day: 1 }).toString()
      return { first: mondayOf(first), count: 42 }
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
  const date = Temporal.PlainDate.from(anchor)
  switch (view) {
    case "month":
      return date.with({ day: 1 }).add({ months: direction }).toString()
    case "week":
      return date.add({ days: 7 * direction }).toString()
    case "day":
      return date.add({ days: direction }).toString()
    case "agenda":
      return date.add({ days: 30 * direction }).toString()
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

export interface PlacedTimed {
  readonly entry: CalendarEntry
  /** Column inside its cluster of overlapping entries, and how many columns the cluster has. */
  readonly column: number
  readonly columns: number
}

/**
 * Lays out one day's timed entries: overlapping entries share the width in columns, each taking the
 * first column free at its start. Entries shorter than `minMinutes` count as that long, so short
 * events that are drawn taller do not overlap.
 */
export const layoutDay = (
  entries: ReadonlyArray<CalendarEntry>,
  minMinutes = 20,
): ReadonlyArray<PlacedTimed> => {
  const sorted = entries.toSorted(
    (a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute,
  )
  const placed: Array<{ entry: CalendarEntry; column: number; cluster: number }> = []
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
    placed.push({ entry, column, cluster })
  }
  return placed.map(({ entry, column, cluster: index }) => ({
    entry,
    column,
    columns: clusterColumns[index] ?? 1,
  }))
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
 * its last day in the row, in the first lane where it overlaps no other bar. Longer bars go first,
 * then events before task due dates (tasks can be many and would push events out of sight), then
 * all-day before timed, then by start.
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
        a.column - b.column ||
        b.span - a.span ||
        Number(a.entry.kind === "task") - Number(b.entry.kind === "task") ||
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

/** Minutes a new event's start rounds up to. */
const NEW_EVENT_STEP = 30

/**
 * Where a new event starts: on the day in view, at the next half hour when that day is today,
 * else at 9:00, in `timezone`.
 */
export const newEventStart = (day: string, now: number, timezone: string): Date => {
  const zoned = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timezone)
  const start =
    zoned.toPlainDate().toString() === day
      ? zoned.round({
          smallestUnit: "minute",
          roundingIncrement: NEW_EVENT_STEP,
          roundingMode: "ceil",
        })
      : Temporal.PlainDate.from(day).toZonedDateTime({ timeZone: timezone, plainTime: "09:00" })
  return new Date(start.epochMilliseconds)
}
