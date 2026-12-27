/*
 * Dates and time zones with the browser's own `Intl`: a date is `YYYY-MM-DD` counted as UTC
 * midnight, a wall-clock time in a zone comes from `formatToParts`. The server keeps the
 * recurrence rules; the browser only places what it is sent, so it needs no date library.
 */
import type { EventOccurrence } from "../types.ts"

/** Stable identity of one occurrence: its event plus the un-overridden series start. */
export const occurrenceKey = (occurrence: EventOccurrence): string =>
  `${occurrence.eventId}|${occurrence.occurrenceStart.toISOString()}`

const pad = (value: number) => String(value).padStart(2, "0")

const DAY_MS = 86_400_000

/** UTC midnight of a `YYYY-MM-DD` date; `NaN` for one that is not a date. */
const utcOf = (date: string) => Date.parse(`${date}T00:00:00Z`)

/** The `YYYY-MM-DD` of an instant read in UTC. */
const dateOfUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** Whether `date` is a real `YYYY-MM-DD` date (not `2026-02-30`). */
export const isDate = (date: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(utcOf(date)) && dateOfUtc(utcOf(date)) === date

const zoneFormats = new Map<string, Intl.DateTimeFormat>()

/** The wall clock of an instant in a time zone; throws a `RangeError` for an unknown zone. */
export const wallAt = (
  ms: number,
  timeZone: string,
): { date: string; hour: number; minute: number; second: number } => {
  let format = zoneFormats.get(timeZone)
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
    zoneFormats.set(timeZone, format)
  }
  const parts: Record<string, string> = {}
  for (const part of format.formatToParts(ms)) parts[part.type] = part.value
  return {
    date: `${(parts["year"] ?? "").padStart(4, "0")}-${parts["month"]}-${parts["day"]}`,
    hour: Number(parts["hour"]) % 24,
    minute: Number(parts["minute"]),
    second: Number(parts["second"]),
  }
}

/** How far a zone's wall clock is ahead of UTC at an instant, in milliseconds. */
const offsetAt = (ms: number, timeZone: string) => {
  const wall = wallAt(ms, timeZone)
  const [year = 0, month = 1, day = 1] = wall.date.split("-").map(Number)
  return (
    Date.UTC(year, month - 1, day, wall.hour, wall.minute, wall.second) -
    Math.floor(ms / 1000) * 1000
  )
}

/** Local wall-clock `date` (`YYYY-MM-DD`) and `time` (`HH:MM`) of an instant in a time zone. */
export const toWall = (instant: Date, timeZone: string): { date: string; time: string } => {
  const wall = wallAt(instant.getTime(), timeZone)
  return { date: wall.date, time: `${pad(wall.hour)}:${pad(wall.minute)}` }
}

/**
 * Instant for a wall-clock date and time (`HH:MM` or `HH:MM:SS`) in a time zone; `undefined` for
 * a date, a time or a zone that does not exist. A time the clocks skip moves on by the gap, and
 * one they pass twice is the earlier, as Temporal's `compatible` does.
 */
export const fromWall = (date: string, time: string, timeZone: string): Date | undefined => {
  const seconds = time.length === 5 ? `${time}:00` : time
  if (!isDate(date) || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(seconds)) return undefined
  const local = Date.parse(`${date}T${seconds}Z`)
  try {
    const before = offsetAt(local - DAY_MS, timeZone)
    const after = offsetAt(local + DAY_MS, timeZone)
    const fits = [local - before, local - after].filter(
      (candidate) => offsetAt(candidate, timeZone) === local - candidate,
    )
    return new Date(fits.length === 0 ? local - before : Math.min(...fits))
  } catch {
    return undefined
  }
}

/** All-day values are stored as UTC midnight of their calendar date. */
export const allDayInstant = (date: string): Date => new Date(`${date}T00:00:00Z`)

/** The calendar date of a stored all-day value. */
export const allDayDate = (instant: Date): string => instant.toISOString().slice(0, 10)

/** Adds whole days to a `YYYY-MM-DD` date. */
export const addDays = (date: string, days: number): string =>
  dateOfUtc(utcOf(date) + days * DAY_MS)

/** The first day of the month `months` after the one of `date`. */
export const addMonths = (date: string, months: number): string => {
  const at = new Date(utcOf(date))
  return dateOfUtc(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + months, 1))
}

/** 1 for Monday to 7 for Sunday. */
export const isoWeekday = (date: string): number =>
  ((new Date(utcOf(date)).getUTCDay() + 6) % 7) + 1

/** Today in a time zone. */
export const todayIn = (timeZone: string): string => wallAt(Date.now(), timeZone).date

export const TIMEZONE_FALLBACK = "UTC"

/** IANA time zones for the picker, always including the current value. */
export const timeZoneOptions = (current: string): ReadonlyArray<string> => {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []
  const set = new Set<string>([current, TIMEZONE_FALLBACK, ...supported])
  return [...set].toSorted((a, b) => a.localeCompare(b))
}

export const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const
export type Weekday = (typeof WEEKDAYS)[number]

export const weekdayOf = (date: string): Weekday => WEEKDAYS[isoWeekday(date) - 1] ?? "MO"

export type RecurrenceFreq = "none" | "daily" | "weekly" | "monthly" | "yearly" | "custom"
export type RecurrenceEnd = "never" | "until" | "count"

/** Form state of the recurrence builder. `custom` keeps the raw RRULE text. */
export interface RecurrenceState {
  readonly freq: RecurrenceFreq
  readonly weekdays: ReadonlyArray<Weekday>
  readonly end: RecurrenceEnd
  readonly until: string
  readonly count: number
  readonly custom: string
}

export const defaultRecurrence = (startDate: string): RecurrenceState => ({
  freq: "none",
  weekdays: [weekdayOf(startDate)],
  end: "never",
  until: startDate,
  count: 10,
  custom: "",
})

/**
 * The repeat rule after the start date moved from `previous` to `next`: weekdays and the end date
 * that still hold the defaults of the old start follow the new one, so a weekly series starts on
 * the event's own day. Days or an end date the person picked stay as they are.
 */
export const retargetRecurrence = (
  recurrence: RecurrenceState,
  previous: string,
  next: string,
): RecurrenceState => {
  if (previous === next || previous === "" || next === "") return recurrence
  const untouchedDays =
    recurrence.weekdays.length === 1 && recurrence.weekdays[0] === weekdayOf(previous)
  return {
    ...recurrence,
    weekdays: untouchedDays ? [weekdayOf(next)] : recurrence.weekdays,
    until: recurrence.until === previous ? next : recurrence.until,
  }
}

const FREQ_BY_RRULE: Readonly<Record<string, RecurrenceFreq>> = {
  DAILY: "daily",
  WEEKLY: "weekly",
  MONTHLY: "monthly",
  YEARLY: "yearly",
}

const ALLOWED_RRULE_KEYS: Readonly<Record<string, true>> = {
  FREQ: true,
  BYDAY: true,
  UNTIL: true,
  COUNT: true,
}

const UNTIL_PATTERN = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z)?$/

/**
 * Reads an RRULE into builder state. Anything the builder cannot express (INTERVAL, BYMONTHDAY,
 * ...) becomes `custom` so it round-trips unchanged.
 */
export const parseRecurrence = (
  rrule: string | null,
  timeZone: string,
  startDate: string,
): RecurrenceState => {
  const base = defaultRecurrence(startDate)
  if (rrule === null || rrule.trim() === "") return base
  const custom: RecurrenceState = { ...base, freq: "custom", custom: rrule }

  const parts = new Map<string, string>()
  for (const part of rrule.split(";")) {
    const eq = part.indexOf("=")
    if (eq <= 0) return custom
    parts.set(part.slice(0, eq).toUpperCase(), part.slice(eq + 1))
  }
  if ([...parts.keys()].some((key) => ALLOWED_RRULE_KEYS[key] !== true)) return custom
  if (parts.has("UNTIL") && parts.has("COUNT")) return custom

  const freq = FREQ_BY_RRULE[parts.get("FREQ") ?? ""]
  if (freq === undefined) return custom

  let weekdays: ReadonlyArray<Weekday> = base.weekdays
  if (parts.has("BYDAY")) {
    if (freq !== "weekly") return custom
    const days = (parts.get("BYDAY") ?? "").split(",")
    if (!days.every((day): day is Weekday => (WEEKDAYS as ReadonlyArray<string>).includes(day))) {
      return custom
    }
    weekdays = WEEKDAYS.filter((day) => days.includes(day))
  }

  let end: RecurrenceEnd = "never"
  let until = base.until
  let count = base.count
  if (parts.has("COUNT")) {
    const parsed = Number(parts.get("COUNT"))
    if (!Number.isInteger(parsed) || parsed < 1) return custom
    end = "count"
    count = parsed
  }
  if (parts.has("UNTIL")) {
    const match = UNTIL_PATTERN.exec(parts.get("UNTIL") ?? "")
    if (match === null) return custom
    const [, y, m, d, hh, mm, ss] = match
    const date = `${y}-${m}-${d}`
    if (!isDate(date)) return custom
    if (hh !== undefined) {
      const instant = Date.parse(`${date}T${hh}:${mm}:${ss}Z`)
      if (Number.isNaN(instant)) return custom
      try {
        until = wallAt(instant, timeZone).date
      } catch {
        return custom
      }
    } else {
      until = date
    }
    end = "until"
  }

  return { freq, weekdays, end, until, count, custom: "" }
}

/** Builds the RRULE for builder state. Returns `null` for non-recurring events. */
export const buildRrule = (
  state: RecurrenceState,
  timeZone: string,
  startDate: string,
): string | null => {
  if (state.freq === "none") return null
  if (state.freq === "custom") return state.custom.trim() === "" ? null : state.custom.trim()
  const parts = [`FREQ=${state.freq.toUpperCase()}`]
  if (state.freq === "weekly") {
    const days = WEEKDAYS.filter((day) => state.weekdays.includes(day))
    parts.push(`BYDAY=${(days.length > 0 ? days : [weekdayOf(startDate)]).join(",")}`)
  }
  if (state.end === "until") {
    const endOfDay = fromWall(state.until, "23:59:59", timeZone)
    if (endOfDay === undefined) throw new RangeError(`${state.until} is not a date in ${timeZone}`)
    parts.push(`UNTIL=${endOfDay.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`)
  } else if (state.end === "count") {
    parts.push(`COUNT=${state.count}`)
  }
  return parts.join(";")
}
