/**
 * The calendar's web half. Every place loads its code when it is first shown: the calendar's
 * page, an event's page, a project's calendar, the events beside a task or a doc, an event in a
 * doc and its settings. Its words come with each place, in the reader's language.
 */
import { defineWeb, lazy } from "@audit/component-sdk/web"

const places = () => import("./web/places.tsx")

const event = (target: { readonly entityId: string }) => `/x/calendar/?event=${target.entityId}`

export default defineWeb({
  pages: {
    "/": lazy(() => import("./web/page.tsx")),
    "/event/:id": lazy(() => import("./web/event-page.tsx")),
  },
  projectViews: { calendar: lazy(() => import("./web/project-view.tsx")) },
  sections: {
    task_events: lazy(() => places().then((module) => module.section)),
    doc_events: lazy(() => places().then((module) => module.section)),
  },
  embeds: { event: lazy(() => places().then((module) => module.embed)) },
  settings: {
    user: lazy(() => places().then((module) => module.settings)),
    project: lazy(() => places().then((module) => module.settings)),
  },
  commands: { "new-event": (context) => context.navigate("/?new=1") },
  menus: {
    schedule: (target, context) =>
      context.navigate(`/?new=1&link=${target.kind === "doc" ? "doc" : "task"}:${target.id}`),
  },
  notifications: {
    event_invited: event,
    event_changed: event,
    event_reminder: event,
  },
})
