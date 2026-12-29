/**
 * The calendar's web half. Every place loads its own code when it is first shown, and only that:
 * the calendar's page, an event's page, a project's calendar, the events beside a task or a doc,
 * the next ones on home, an event in a doc and its settings. A card (a section, an embed) needs
 * none of the calendar's page or forms. Its words come with each place, in the reader's language.
 */
import { defineWeb, lazy } from "@audit/component-sdk/web"
import { openingReads } from "./web/opening.ts"

const section = lazy(() => import("./web/section.tsx"))
const settings = lazy(() => import("./web/settings.tsx"))

const event = (target: { readonly entityId: string }) => `/x/calendar/event/${target.entityId}`

export default defineWeb({
  pages: {
    "/": lazy(() => import("./web/page.tsx")),
    "/event/:id": lazy(() => import("./web/event-page.tsx")),
  },
  // The days the page opens on depend on the address and the reader's time zone; the calendars
  // and an event's page are named in the manifest.
  reads: { "/": (page, context) => openingReads(page.search, context.timeZone) },
  projectViews: { calendar: lazy(() => import("./web/project-view.tsx")) },
  sections: {
    task_events: section,
    doc_events: section,
    home_events: lazy(() => import("./web/home.tsx")),
  },
  embeds: { event: lazy(() => import("./web/embed.tsx")) },
  settings: { user: settings, project: settings },
  commands: { "new-event": (context) => context.navigate("/?new=1") },
  menus: {
    // The form over the page the person is on, not the calendar.
    schedule: (target, context) =>
      context.overlay(
        lazy(() => import("./web/schedule.tsx").then((module) => module.scheduleSlot(target.id))),
      ),
  },
  notifications: {
    event_invited: event,
    event_changed: event,
    event_reminder: event,
  },
})
