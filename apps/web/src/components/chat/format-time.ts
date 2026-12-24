const formats = new Map<string, Intl.DateTimeFormat>()

/**
 * Formats a chat timestamp with the active UI locale: `short` is the clock time, `full` is the date
 * and time. One formatter per locale and style, made on first use: a channel formats several
 * timestamps per message on every render, and making a formatter costs far more than using one.
 */
export function formatMessageTime(
  value: Date | string | number,
  locale: string,
  style: "short" | "full",
): string {
  const key = `${locale}|${style}`
  let format = formats.get(key)
  if (format === undefined) {
    format = new Intl.DateTimeFormat(
      locale,
      style === "short"
        ? { hour: "2-digit", minute: "2-digit" }
        : { dateStyle: "full", timeStyle: "short" },
    )
    formats.set(key, format)
  }
  return format.format(new Date(value))
}
