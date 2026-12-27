const formats = new Map<string, Intl.DateTimeFormat>()

/**
 * Formats a chat timestamp with the active UI locale, in the profile's time zone (the browser's
 * when there is none): `short` is the clock time, written as the rest of the app writes it
 * (`4:38 PM`), `full` is the date and time. One formatter per locale, style and zone, made on first
 * use: a channel formats several timestamps per message on every render, and making a formatter
 * costs far more than using one.
 */
export function formatMessageTime(
  value: Date | string | number,
  locale: string,
  style: "short" | "full",
  timeZone: string | undefined,
): string {
  const key = `${locale}|${style}|${timeZone ?? ""}`
  let format = formats.get(key)
  if (format === undefined) {
    format = new Intl.DateTimeFormat(
      locale,
      style === "short"
        ? { hour: "numeric", minute: "2-digit", timeZone }
        : { dateStyle: "full", timeStyle: "short", timeZone },
    )
    formats.set(key, format)
  }
  return format.format(new Date(value))
}
