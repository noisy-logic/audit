import { t } from "@lingui/core/macro"
import type { NotificationRoute } from "../inbox.ts"
import type { WebFeature } from "../web-features.ts"
import { calendarActions, eventActions } from "./actions.ts"
import { calendarRealtime } from "./realtime.ts"

/** An event on the calendar, on its day when known. */
const eventHref = (event: { readonly id: string; readonly startsAt?: string | undefined }) =>
  event.startsAt === undefined
    ? `/calendar?event=${event.id}`
    : `/calendar?event=${event.id}&date=${event.startsAt.slice(0, 10)}`

const openEvent: NotificationRoute = (notification, text) =>
  eventHref({ id: notification.entityId, startsAt: text("startsAt") ?? undefined })

/** The calendar's web half: its pages, events as items, invitations and reminders. */
export const calendarWebFeature: WebFeature = {
  id: "calendar",
  navigation: [
    {
      id: "calendar",
      group: "workspace",
      label: () => t`Calendar`,
      icon: "calendar",
      path: "/calendar",
      keywords: ["events"],
      places: ["sidebar", "palette"],
      after: "docs",
    },
    {
      id: "project-calendar",
      group: "project",
      label: () => t`Calendar`,
      icon: "calendar",
      path: "/p/$key/calendar",
      places: ["sidebar", "palette"],
      after: "project-list",
    },
  ],
  realtime: calendarRealtime,
  items: { event: { href: eventHref, live: true } },
  notifications: { event_invited: openEvent, event_changed: openEvent, event_reminder: openEvent },
  actions: { event: eventActions, calendar: calendarActions },
  // A project's calendar shows its tasks by due date.
  taskViews: [["calendar"]],
  projectViews: [{ id: "calendar", label: () => t`Calendar`, after: "docs" }],
}
