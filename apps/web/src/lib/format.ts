import { i18n } from "../i18n.ts"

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

const formatterFor = (locale: string, withTime: boolean): Intl.DateTimeFormat => {
  const key = `${locale}|${withTime ? "t" : "d"}`
  let format = dateFormats.get(key)
  if (format === undefined) {
    format = new Intl.DateTimeFormat(
      locale,
      withTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" },
    )
    dateFormats.set(key, format)
  }
  return format
}

/** The app's one calendar date in the UI locale, e.g. "Dec 24, 2026" / "24 de dez. de 2026". */
export const formatDate = (date: Date): string => formatterFor(i18n.locale, false).format(date)

/** The app's one date with time in the UI locale, e.g. "Dec 24, 2026, 2:30 PM", for exact timestamps. */
export const formatDateTime = (date: Date): string => formatterFor(i18n.locale, true).format(date)
