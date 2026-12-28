let source = (): string => new Date().toISOString().slice(0, 10)

/**
 * Tells the kit what today is for the reader: the app's, in their profile's time zone. Until then
 * (a test, a page before the session), today is UTC's. Apart from the date fields, so setting it
 * loads none of them.
 */
export const setTodaySource = (next: () => string): void => {
  source = next
}

/** Today for the reader, as an ISO date. */
export const todayIso = (): string => source()
