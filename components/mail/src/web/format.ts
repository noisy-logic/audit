/** Dates, sizes and names in the reader's language and time zone. */
import type { Mailbox } from "./types.ts"

const formatters = new Map<string, Intl.DateTimeFormat>()

/**
 * One formatter per language, zone and shape: making one costs far more than using it, and a list
 * scrolling through thousands of rows formats several dates for each. The zone is its own
 * argument: no caller can forget it and format in the device's zone.
 */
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

const sameDay = (a: Date, b: Date, timeZone: string) => {
  const day = formatter("en-CA", timeZone, { dateStyle: "short" })
  return day.format(a) === day.format(b)
}

const sameYear = (a: Date, b: Date, timeZone: string) => {
  const year = formatter("en", timeZone, { year: "numeric" })
  return year.format(a) === year.format(b)
}

/** Time for today, day and month this year, the short date before. */
export const listDate = (iso: string, locale: string, timeZone: string, now = new Date()) => {
  const date = new Date(iso)
  if (sameDay(date, now, timeZone))
    return formatter(locale, timeZone, { timeStyle: "short" }).format(date)
  if (sameYear(date, now, timeZone))
    return formatter(locale, timeZone, { day: "numeric", month: "short" }).format(date)
  return formatter(locale, timeZone, { dateStyle: "short" }).format(date)
}

export const fullDate = (iso: string, locale: string, timeZone: string) =>
  formatter(locale, timeZone, { dateStyle: "full", timeStyle: "short" }).format(new Date(iso))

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

/** What a `mailto:` link asks for (RFC 6068), as fields of a new message. */
export interface MailtoLink {
  readonly to: ReadonlyArray<Mailbox>
  readonly cc: ReadonlyArray<Mailbox>
  readonly bcc: ReadonlyArray<Mailbox>
  readonly subject: string
  readonly text: string
}

/** Percent-decoded, or as written when the escape is malformed (`%zz`). */
const decodeLoose = (text: string): string => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * The addresses, copies, subject and body of a `mailto:` link. `+` stays a plus, as the RFC says;
 * addresses that do not parse are left out.
 */
export const parseMailto = (href: string): MailtoLink => {
  const rest = href.replace(/^mailto:/i, "")
  const mark = rest.indexOf("?")
  const fields = {
    to: [decodeLoose(mark === -1 ? rest : rest.slice(0, mark))],
    cc: [""],
    bcc: [""],
  }
  let subject = ""
  let text = ""
  for (const pair of mark === -1 ? [] : rest.slice(mark + 1).split("&")) {
    const equals = pair.indexOf("=")
    const name = decodeLoose(equals === -1 ? pair : pair.slice(0, equals)).toLowerCase()
    const value = equals === -1 ? "" : decodeLoose(pair.slice(equals + 1))
    if (name === "to" || name === "cc" || name === "bcc") fields[name].push(value)
    else if (name === "subject") subject = value.replace(/[\r\n]+/g, " ").slice(0, 998)
    else if (name === "body") text = value.replace(/\r\n/g, "\n")
  }
  return {
    to: parseAddresses(fields.to.join(",")).mailboxes,
    cc: parseAddresses(fields.cc.join(",")).mailboxes,
    bcc: parseAddresses(fields.bcc.join(",")).mailboxes,
    subject,
    text,
  }
}
