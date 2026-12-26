import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"

/** Calendars and their events. */
export const calendarRealtime: RealtimeFeature = {
  events: {
    EventChanged: {
      invalidate: (event) => [["calendar-events"], ...linkedEntityKeys(event.eventId)],
    },
    CalendarChanged: { invalidate: () => [["calendars"], ["calendar-events"]] },
  },
  liveKeys: [["calendars"], ["calendar-events"]],
}
