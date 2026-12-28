/**
 * Every time and every "today" the interface shows, in one place: the person's profile time zone
 * (the device's until the profile is known), the days counted in it, and the dates and times
 * written in the UI locale. Nothing else in the interface formats a date or reads the device's
 * clock fields (`time-rule.test.ts` holds that).
 *
 * Two kinds of date:
 * - A moment (a message, a comment, an event's start) is shown in the profile's zone.
 * - A day (a task's due date) is the same day for everyone: it is stored at UTC midnight and read
 *   in UTC, wherever the reader is. Only "today", against which it is late or near, is the
 *   person's.
 */
import { i18n } from "./i18n.ts"
import { createStore, type Readable } from "./store.ts"

/** The zone the device's clock is set to. */
export const deviceZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone

const profile = createStore<string | null>(null)

/** The profile's time zone once the session is known; `null` before and signed out. */
export const profileZone: Readable<string | null> = profile

/** Called with the session's profile: from then on every time is shown in its zone. */
export const setProfileZone = (zone: string | null): void => profile.set(zone)

let tracked: () => void = () => {}

/**
 * Lets an interface's reactivity follow the zone: `read` runs at every `timeZone()`, so a
 * framework signal read there makes every text written with it change with the profile.
 */
export const trackZone = (read: () => void): void => {
  tracked = read
}

/** The zone every time is shown in: the profile's, the device's until it is known. */
export const timeZone = (): string => {
  tracked()
  return profile.get() ?? deviceZone()
}

const formats = new Map<string, Intl.DateTimeFormat>()

/** One formatter per locale, zone and shape: making one costs far more than using it. */
const formatter = (
  locale: string,
  zone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat => {
  const key = `${locale}|${zone}|${JSON.stringify(options)}`
  let format = formats.get(key)
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone })
    formats.set(key, format)
  }
  return format
}

/**
 * A moment in the profile's zone (or `zone`, to compare with another), in the UI locale, in any
 * shape the options ask for.
 */
export const formatMoment = (
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions,
  zone: string = timeZone(),
): string => formatter(i18n.locale, zone, options).format(new Date(value))

/** "Dec 24, 2026". */
export const formatDate = (value: Date | string | number): string =>
  formatMoment(value, { dateStyle: "medium" })

/** "Dec 24, 2026, 2:30 PM", for exact timestamps. */
export const formatDateTime = (value: Date | string | number): string =>
  formatMoment(value, { dateStyle: "medium", timeStyle: "short" })

/** The clock time, "4:38 PM"; in `zone` to compare with another. */
export const formatTime = (value: Date | string | number, zone?: string): string =>
  formatMoment(value, { hour: "numeric", minute: "2-digit" }, zone)

/** A zone as people name it: its city, "Sao Paulo" for `America/Sao_Paulo`. */
export const zoneName = (zone: string): string =>
  (zone.split("/").at(-1) ?? zone).replaceAll("_", " ")

/** "Sunday, December 27, 2026 at 4:38 PM", where the whole date is wanted (a message's title). */
export const formatFullDateTime = (value: Date | string | number): string =>
  formatMoment(value, { dateStyle: "full", timeStyle: "short" })

/** The hour (0–23) of a moment in the profile's zone. */
export const hourOf = (value: Date | string | number): number =>
  Number(
    formatter("en-US", timeZone(), { hour: "numeric", hourCycle: "h23" }).format(new Date(value)),
  )

// --- Days -------------------------------------------------------------------

/** A calendar day, `YYYY-MM-DD`. */
export type Day = string

/** The day a moment falls on in `zone` (the profile's by default). */
export const dayOf = (value: Date | string | number, zone: string = timeZone()): Day =>
  formatter("en-CA", zone, { year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(value),
  )

/** Today in `zone` (the profile's by default). */
export const today = (now: Date = new Date(), zone: string = timeZone()): Day => dayOf(now, zone)

const DAY_MS = 86_400_000
const utcMs = (day: Day) => Date.parse(`${day}T00:00:00Z`)

/** The day `count` days after `day` (before, when negative). */
export const addDays = (day: Day, count: number): Day =>
  new Date(utcMs(day) + count * DAY_MS).toISOString().slice(0, 10)

/** Whole days from `from` to `to`: 1 from today to tomorrow, -1 to yesterday. */
export const daysBetween = (from: Day, to: Day): number =>
  Math.round((utcMs(to) - utcMs(from)) / DAY_MS)

/** The day a due date names: stored at UTC midnight, the same day for everyone. */
export const dueDay = (dueAt: Date): Day => dueAt.toISOString().slice(0, 10)

/** The `Date` a day is stored as: its UTC midnight. */
export const dateOfDay = (day: Day): Date => new Date(utcMs(day))

/** The offset of `zone` from UTC at `at`, in milliseconds (−3 h in Bahia). */
const offsetAt = (at: number, zone: string): number => {
  const parts = formatter("en-US", zone, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    hourCycle: "h23",
  }).formatToParts(at)
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0)
  const wall = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  )
  return wall - Math.floor(at / 1000) * 1000
}

/** The moment a day begins in `zone` (the profile's by default): its midnight there. */
export const dayStart = (day: Day, zone: string = timeZone()): Date => {
  const guess = utcMs(day)
  const first = guess - offsetAt(guess, zone)
  // Across a change of clocks the offset at midnight differs from the one at UTC midnight.
  return new Date(guess - offsetAt(first, zone))
}

/** A day in the UI locale, in any shape the options ask for ("Sunday, December 27"). */
export const formatDay = (day: Day, options: Intl.DateTimeFormatOptions): string =>
  formatter(i18n.locale, "UTC", options).format(utcMs(day))

/** Half a year: a day nearer than this is the nearest of its name, before or after today. */
const NEAREST_DAYS = 183

/**
 * A due date as lists and cards name it: "Jan 15" / "15 Jan". Without a year it is always the
 * nearest such day, past or to come; one further away shows its year.
 */
export const formatShortDay = (dueAt: Date, now: Date = new Date()): string =>
  formatDay(dueDay(dueAt), {
    day: "numeric",
    month: "short",
    ...(Math.abs(daysBetween(today(now), dueDay(dueAt))) > NEAREST_DAYS ? { year: "numeric" } : {}),
  })

/** A due date in words, as a task's field reads: "30 January", the year when it is not this year's. */
export const formatLongDay = (dueAt: Date, now: Date = new Date()): string =>
  formatDay(dueDay(dueAt), {
    day: "numeric",
    month: "long",
    ...(dueDay(dueAt).slice(0, 4) === today(now).slice(0, 4) ? {} : { year: "numeric" }),
  })

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
]

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>()

/**
 * "3 hours ago" / "vor 3 Stunden" in the UI locale; "now" for anything under a minute. `short` for
 * narrow columns: "3 hr. ago".
 */
export const relativeTime = (
  date: Date,
  now: Date = new Date(),
  style: Intl.RelativeTimeFormatStyle = "long",
): string => {
  const key = `${i18n.locale}|${style}`
  let format = relativeFormats.get(key)
  if (format === undefined) {
    format = new Intl.RelativeTimeFormat(i18n.locale, { numeric: "auto", style })
    relativeFormats.set(key, format)
  }
  const seconds = (date.getTime() - now.getTime()) / 1000
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit)
  }
  return format.format(0, "second")
}

// --- The device's zone against the profile's --------------------------------

const ZONE_ANSWER = "audit:zone-answer"

/**
 * Whether to tell the person that the profile's zone is not this device's: only when they differ,
 * and not again on this device once they kept the profile's for this device's zone.
 */
export const zoneMismatch = (profileZoneName: string, device: string = deviceZone()): boolean => {
  if (sameZone(profileZoneName, device)) return false
  try {
    return localStorage.getItem(ZONE_ANSWER) !== `${profileZoneName}|${device}`
  } catch {
    return true
  }
}

/** Remembers on this device that the person keeps the profile's zone while the device is here. */
export const keepProfileZone = (profileZoneName: string, device: string = deviceZone()): void => {
  try {
    localStorage.setItem(ZONE_ANSWER, `${profileZoneName}|${device}`)
  } catch {
    // Storage unavailable: the line comes back next time, which is all that is lost.
  }
}

/**
 * Two zones that read every clock the same ("UTC" and "Etc/UTC", Bahia and Fortaleza) are one
 * zone to the person: their offsets agree in winter and in summer.
 */
const sameZone = (a: string, b: string): boolean => {
  if (a === b) return true
  try {
    const year = new Date().getUTCFullYear()
    return [Date.UTC(year, 0, 15), Date.UTC(year, 6, 15)].every((at) => {
      const offset = (zone: string) =>
        formatter("en", zone, { timeZoneName: "longOffset" }).format(at)
      return offset(a) === offset(b)
    })
  } catch {
    return false
  }
}
