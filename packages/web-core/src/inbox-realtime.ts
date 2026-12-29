import { patchArchived, patchRead, patchThen } from "./inbox-actions.ts"
import { keys } from "./queries.ts"
import type { RealtimeFeature } from "./realtime/cache.ts"

/**
 * The person's inbox: their notifications reach every tab through the `inbox` scope. A read or an
 * archive patches the lists in place; a new notification, or a change the event does not spell
 * out (unread again, back from the archive, folded into another), asks for the open list and the
 * badge again, and for the archive only when it shows.
 */
export const inboxRealtime: RealtimeFeature = {
  events: {
    NotificationChanged: {
      apply: (queryClient, event) => {
        const ids = new Set<string>([event.notificationId])
        if (event.kind === "read") void patchThen(queryClient, () => patchRead(queryClient, ids))
        if (event.kind === "archived")
          void patchThen(queryClient, () => patchArchived(queryClient, ids))
      },
      invalidate: (event) =>
        event.kind === "read" || event.kind === "archived"
          ? []
          : [
              keys.notificationList(false),
              keys.notificationUnreadCount,
              keys.notificationList(true),
            ],
    },
  },
  liveKeys: [keys.notifications],
  scopes: ["inbox"],
}
