/**
 * The calendar component's server: its item types, routes, feed, reminders, project calendars,
 * a person's export and demo data. Everything it reaches of Audit goes through `host`.
 *
 * `createCalendarServer(options)` takes the clock as a test seam; the package's entry
 * (`server.ts`) passes none.
 */
import type { AssistantToolProvider } from "@audit/component-assistant/tools"
import { type ComponentServer, extensionRef, type ServerHost } from "@audit/component-sdk/server"
import { calendarAssistantTools } from "./assistant.ts"
import { type Announcement, createCalendarService } from "./calendar.ts"
import { createFeed } from "./feed.ts"
import { defineItems } from "./items.ts"
import { createReminders, REMINDER_JOB } from "./reminders.ts"
import { calendarRoutes } from "./routes.ts"
import { seedCalendar } from "./seed.ts"

export interface CalendarOptions {
  readonly now?: () => Date
}

export const createCalendarServer = (options: CalendarOptions = {}): ComponentServer => ({
  register: (host: ServerHost) => {
    const now = options.now ?? (() => new Date())
    const reminders = createReminders(host, now)
    const calendar = createCalendarService(host, {
      // Open tabs that can read the item reload it; what changed travels as ids only.
      announce: async (announcements: ReadonlyArray<Announcement>) => {
        for (const { topic, itemId, data } of announcements) {
          await host.realtime.publish({ to: "readers", itemId }, topic, data)
        }
      },
      reschedule: (seriesIds) => reminders.schedule(seriesIds),
    })
    const feed = createFeed(host, now)

    defineItems(host)
    calendarRoutes(host, calendar, feed)
    // The assistant, where it runs, may list the person's events and propose new ones.
    host.services.implement(
      extensionRef<AssistantToolProvider>("assistant.tools"),
      calendarAssistantTools(calendar, async (id) => (await host.people.get(id))?.name ?? null),
    )
    host.jobs.handle(REMINDER_JOB, (data) => reminders.run(data))

    // Every project gets a calendar, also those made before the component ran.
    host.events.on(
      "ProjectChanged",
      async (event) => {
        if (event.data.kind !== "created" || event.entityId === null) return
        const project =
          event.actorId === null ? null : await host.projects.get(event.actorId, event.entityId)
        await calendar.provisionProject(
          event.entityId,
          // A catch-up names nobody who may see the project, so not its name either.
          project?.name ?? "Calendar",
          event.actorId,
        )
      },
      { durable: true },
    )

    // The person's own events, as they may see them; its tables are exported besides.
    host.people.exports(async (userId) => ({ events: await calendar.exportEvents(userId) }))

    host.seed((owner) => seedCalendar(host, calendar, owner, now()))
  },
  activate: async (host: ServerHost) => {
    await createReminders(host, options.now).resumeMoved()
  },
})
