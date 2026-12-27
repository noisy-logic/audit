import { i18n } from "./i18n.ts"

const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const

/**
 * Localised byte count, e.g. `12.5 MB` in English, using the browser's unit formatting. Whole
 * bytes read `0 B` / `512 B`: the browser's own byte unit spells "byte", which looks broken
 * beside `kB` and `MB`.
 */
export const formatBytes = (locale: string, bytes: number): string => {
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  if (index === 0) return `${new Intl.NumberFormat(locale).format(value)} B`
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: units[index],
    maximumFractionDigits: 1,
  }).format(value)
}

const dateFormats = new Map<string, Intl.DateTimeFormat>()

const formatterFor = (
  locale: string,
  withTime: boolean,
  timeZone: string | undefined,
): Intl.DateTimeFormat => {
  const key = `${locale}|${withTime ? "t" : "d"}|${timeZone ?? ""}`
  let format = dateFormats.get(key)
  if (format === undefined) {
    format = new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      ...(withTime ? { timeStyle: "short" } : {}),
      ...(timeZone === undefined ? {} : { timeZone }),
    })
    dateFormats.set(key, format)
  }
  return format
}

/**
 * The app's one calendar date in the UI locale, e.g. "Dec 24, 2026" / "24 de dez. de 2026". Pass
 * the profile's time zone for a moment people planned in it (an event); without one, the browser's.
 */
export const formatDate = (date: Date, timeZone?: string): string =>
  formatterFor(i18n.locale, false, timeZone).format(date)

/**
 * The app's one date with time in the UI locale, e.g. "Dec 24, 2026, 2:30 PM", for exact
 * timestamps. Pass the profile's time zone for a moment people planned in it (an event).
 */
export const formatDateTime = (date: Date, timeZone?: string): string =>
  formatterFor(i18n.locale, true, timeZone).format(date)

/** A `YYYY-MM-DD` calendar day in the UI locale, e.g. "Dec 24, 2026"; the input as is when malformed. */
export const formatLocalDay = (locale: string, day: string): string => {
  const [year, month, date] = day.split("-").map(Number)
  if (year === undefined || month === undefined || date === undefined) return day
  return formatterFor(locale, false, undefined).format(new Date(year, month - 1, date))
}
