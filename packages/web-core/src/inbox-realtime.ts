import type { RealtimeFeature } from "./realtime/cache.ts"

/** The person's inbox: their notifications reach every tab through the `inbox` scope. */
export const inboxRealtime: RealtimeFeature = {
  events: { NotificationChanged: { invalidate: () => [["notifications"]] } },
  liveKeys: [["notifications"]],
  scopes: ["inbox"],
}
