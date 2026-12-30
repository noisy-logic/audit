/**
 * Dates and times as the reader reads them: in their language and their time zone. Formatters are
 * kept per locale and zone, so a crowded week formats hundreds of times without making new ones.
 */
import { addDays, addMonths, wallAt } from "./dates.ts"

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The zone is its own argument: no caller can forget it and format in the device's zone. */
const formatter = (
  locale: string,
  timeZone: string,
  options: Omit<Intl.DateTimeFormatOptions, "timeZone">,
) => {
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`
  let found = formatters.get(key)
  if (found === undefined) {
    found = new Intl.DateTimeFormat(locale, { ...options, timeZone })
    formatters.set(key, found)
  }
  return found
}

/** An hour of the time grid's gutter: `9 AM` in English, `09` in Portuguese. */
export const formatHour = (hour: number, locale: string): string =>
  formatter(locale, "UTC", { hour: "numeric" }).format(Date.UTC(2000, 0, 1, hour))

/** `9:00 AM` in English, `09:00` in Portuguese. */
export const formatTime = (instant: Date, locale: string, timeZone: string): string =>
  formatter(locale, timeZone, { hour: "numeric", minute: "2-digit" }).format(instant)

/** `4:00 – 5:00 PM`; across midnight without the days, which `formatRange` would name. */
export const formatTimeRange = (start: Date, end: Date, locale: string, timeZone: string): string =>
  wallAt(start.getTime(), timeZone).date === wallAt(end.getTime(), timeZone).date
    ? formatter(locale, timeZone, { hour: "numeric", minute: "2-digit" }).formatRange(start, end)
    : `${formatTime(start, locale, timeZone)} – ${formatTime(end, locale, timeZone)}`

/** A wall-clock `HH:MM` as the reader writes times. */
export const formatWallTime = (time: string, locale: string): string =>
  formatter(locale, "UTC", { hour: "numeric", minute: "2-digit" }).format(
    new Date(`1970-01-01T${time}:00Z`),
  )

const dateOf = (date: string) => new Date(`${date}T12:00:00Z`)

/** A local date (`YYYY-MM-DD`) in words, such as `Tuesday, December 15, 2026`. */
export const formatDay = (
  date: string,
  locale: string,
  style: "full" | "medium" | "weekday" | "short" | "number" | "monthYear" = "full",
): string => {
  const options: Omit<Intl.DateTimeFormatOptions, "timeZone"> =
    style === "full"
      ? { weekday: "long", month: "long", day: "numeric", year: "numeric" }
      : style === "medium"
        ? { month: "short", day: "numeric", year: "numeric" }
        : style === "weekday"
          ? { weekday: "short" }
          : style === "short"
            ? { weekday: "short", month: "short", day: "numeric" }
            : style === "monthYear"
              ? { month: "long", year: "numeric" }
              : { day: "numeric" }
  return formatter(locale, "UTC", options).format(dateOf(date))
}

/** The title of what a view shows: a month, a week's range, a day. */
export const formatRange = (
  first: string,
  last: string,
  locale: string,
  /** For a phone's row: `Tue, Dec 29`, `Dec 28 – Jan 3`, `Dec 2026`. */
  short = false,
): string => {
  if (first === last) return formatDay(first, locale, short ? "short" : "full")
  if (first.endsWith("-01") && last === addDays(addMonths(first, 1), -1)) {
    return formatter(locale, "UTC", { month: short ? "short" : "long", year: "numeric" }).format(
      dateOf(first),
    )
  }
  // Short, the years stay out even across New Year, which `formatRange` would add to both ends.
  if (short) {
    const day = formatter(locale, "UTC", { month: "short", day: "numeric" })
    return `${day.format(dateOf(first))} – ${day.format(dateOf(last))}`
  }
  return formatter(locale, "UTC", { month: "short", day: "numeric", year: "numeric" }).formatRange(
    dateOf(first),
    dateOf(last),
  )
}

/** `30 min`, `2 h`, `1 d`: how long before an event a reminder rings. */
export const formatLead = (minutes: number, locale: string): string => {
  const unit =
    minutes % 1440 === 0 && minutes > 0
      ? { value: minutes / 1440, unit: "day" as const }
      : minutes % 60 === 0 && minutes > 0
        ? { value: minutes / 60, unit: "hour" as const }
        : { value: minutes, unit: "minute" as const }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: unit.unit,
    unitDisplay: "long",
  }).format(unit.value)
}

/**
 * A day as the agenda heads it, in the reader's order (`Wed, Dec 30`, `mié, 30 dic`), cut around
 * its number, which the heading draws large.
 */
export const formatDayHead = (
  date: string,
  locale: string,
): { readonly before: string; readonly number: string; readonly after: string } => {
  const parts = formatter(locale, "UTC", {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).formatToParts(dateOf(date))
  const at = parts.findIndex((part) => part.type === "day")
  const text = (from: number, to?: number) =>
    parts
      .slice(from, to)
      .map((part) => part.value)
      .join("")
  return { before: text(0, at), number: parts[at]?.value ?? "", after: text(at + 1) }
}
