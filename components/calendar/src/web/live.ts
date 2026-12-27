/**
 * Live updates from the server. The calendar publishes `calendar` when a calendar changed and
 * `event` when an event did, to the people who may read it; the events carry ids only.
 */
import type { QueryClient } from "@tanstack/query-core"
import { keys } from "./api.ts"
import type { CalendarHost } from "./host.ts"

/** Refetches what the server says changed; returns the unsubscribe. */
export const watchCalendar = (host: CalendarHost, client: QueryClient): (() => void) => {
  const stops = [
    host.onRealtime("calendar", () => {
      void client.invalidateQueries({ queryKey: keys.calendars })
      void client.invalidateQueries({ queryKey: keys.events })
    }),
    host.onRealtime("event", () => {
      void client.invalidateQueries({ queryKey: keys.events })
    }),
  ]
  return () => {
    for (const stop of stops) stop()
  }
}
