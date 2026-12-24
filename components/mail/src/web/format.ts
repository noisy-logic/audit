/** Dates, sizes and names in the reader's language and time zone. */
import type { Mailbox } from "./types.ts"

const sameDay = (a: Date, b: Date, timeZone: string) => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" })
  return day.format(a) === day.format(b)
}

const sameYear = (a: Date, b: Date, timeZone: string) => {
  const year = new Intl.DateTimeFormat("en", { timeZone, year: "numeric" })
  return year.format(a) === year.format(b)
}

/** Time for today, day and month this year, the short date before. */
export const listDate = (iso: string, locale: string, timeZone: string, now = new Date()) => {
  const date = new Date(iso)
  if (sameDay(date, now, timeZone))
    return new Intl.DateTimeFormat(locale, { timeZone, timeStyle: "short" }).format(date)
  if (sameYear(date, now, timeZone))
    return new Intl.DateTimeFormat(locale, { timeZone, day: "numeric", month: "short" }).format(
      date,
    )
  return new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "short" }).format(date)
}

export const fullDate = (iso: string, locale: string, timeZone: string) =>
  new Intl.DateTimeFormat(locale, { timeZone, dateStyle: "full", timeStyle: "short" }).format(
    new Date(iso),
  )

/** "3 minutes ago", "in 8 seconds". */
export const relativeTime = (iso: string, locale: string, now = Date.now()) => {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000)
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  const abs = Math.abs(seconds)
  if (abs < 60) return format.format(seconds, "second")
  if (abs < 3600) return format.format(Math.round(seconds / 60), "minute")
  if (abs < 86_400) return format.format(Math.round(seconds / 3600), "hour")
  return format.format(Math.round(seconds / 86_400), "day")
}

export const fileSize = (bytes: number, locale: string) => {
  const units = ["byte", "kilobyte", "megabyte", "gigabyte"] as const
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: units[unit],
    unitDisplay: "narrow",
    maximumFractionDigits: value < 10 && unit > 0 ? 1 : 0,
  }).format(value)
}

export const nameOf = (mailbox: Mailbox) =>
  mailbox.name !== undefined && mailbox.name.trim() !== "" ? mailbox.name : mailbox.address

/** `Name <address>`, or the address alone. */
export const fullAddress = (mailbox: Mailbox) =>
  mailbox.name !== undefined && mailbox.name.trim() !== ""
    ? `${mailbox.name} <${mailbox.address}>`
    : mailbox.address

export const initialOf = (mailbox: Mailbox) =>
  (nameOf(mailbox).match(/\p{L}|\p{N}/u)?.[0] ?? "?").toUpperCase()

/** A mail address as the servers accept it. */
export const ADDRESS =
  /^[^\s@<>()",;:\\[\]\p{Cc}]+@[^\s@<>()",;:\\[\]\p{Cc}]+\.[^\s@<>()",;:\\[\]\p{Cc}]+$/u

/**
 * Addresses typed or pasted into a recipient field: `a@b.c`, `Name <a@b.c>`, `"Last, First"
 * <a@b.c>`, separated by commas, semicolons or new lines. Returns what parsed and what did not.
 */
export const parseAddresses = (
  text: string,
): { readonly mailboxes: ReadonlyArray<Mailbox>; readonly invalid: ReadonlyArray<string> } => {
  const mailboxes: Array<Mailbox> = []
  const invalid: Array<string> = []
  const parts = text.match(/(?:"[^"]*"|[^,;\n])+/g) ?? []
  for (const raw of parts) {
    const part = raw.trim()
    if (part === "") continue
    const angled = part.match(/^(.*)<([^<>]+)>$/)
    const address = (angled?.[2] ?? part).trim()
    const name = (angled?.[1] ?? "").trim().replace(/^"(.*)"$/, "$1")
    if (ADDRESS.test(address) && address.length <= 254)
      mailboxes.push(name === "" ? { address } : { name: name.slice(0, 200), address })
    else invalid.push(part)
  }
  return { mailboxes, invalid }
}
