import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"

/**
 * Calendars and their events. The calendar announces its changes as a component does: a
 * `ComponentRealtime` push from `calendar`, topic `event` or `calendar`, with the ids in `data`.
 */
export const calendarRealtime: RealtimeFeature = {
  events: {
    ComponentRealtime: {
      invalidate: (event) => {
        if (event.componentId !== "calendar") return []
        if (event.topic === "calendar") return [["calendars"], ["calendar-events"]]
        const data = event.data as { readonly eventId?: string } | null
        return [
          ["calendar-events"],
          ...(data?.eventId === undefined ? [] : linkedEntityKeys(data.eventId)),
        ]
      },
    },
  },
  liveKeys: [["calendars"], ["calendar-events"]],
}
