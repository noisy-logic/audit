/**
 * Calendar as a built-in feature: everything core asks of it, in one place, as a component's
 * manifest and `register` would say it. Its entity types resolve through `CalendarItems`; a person's
 * calendars, invitations and feed token go with them; every project gets a calendar; its events'
 * exceptions are purged with their series; reminders run as its job.
 */
import { Effect } from "effect"
import { defineFeature } from "../features.ts"
import { softDeleteEntity } from "../entities.ts"
import { maskRichFields } from "../references.ts"
import { insertProjectCalendar } from "./commands.ts"
import { CalendarItems, CalendarReads, CalendarStore } from "./ports.ts"
import { calendarReminder, calendarReminderJob } from "./reminders.ts"
import { seedCalendar } from "./seed.ts"
import { CALENDAR_FEATURE } from "./types.ts"

export const calendarFeature = defineFeature<CalendarStore | CalendarReads | CalendarItems>({
  id: CALENDAR_FEATURE,
  items: Effect.map(Effect.service(CalendarItems), (resolver) => [resolver]),
  contributes: {
    personalData: [
      {
        // Personal calendars and their events nobody else may keep; invitations and the feed.
        erase: (userId) =>
          Effect.gen(function* () {
            const store = yield* CalendarStore
            const owned = yield* store.listOwnedCalendars(userId)
            const ownedEvents = owned.length === 0 ? [] : yield* store.listCalendarEvents(owned)
            for (const id of [...owned, ...ownedEvents]) yield* softDeleteEntity(id)
            yield* store.deleteUserAttendance(userId)
            yield* store.updateIcalTokenHash(userId, null)
          }),
        // The one stored rich text the bundle carries, masked like every other read.
        export: (viewer, userId) =>
          Effect.gen(function* () {
            const rows = yield* (yield* CalendarReads).listExportEvents(viewer, userId)
            return { events: yield* maskRichFields(rows, ["description"]) }
          }),
        withdrawAccess: (userId) =>
          Effect.asVoid(
            Effect.flatMap(Effect.service(CalendarStore), (store) =>
              store.updateIcalTokenHash(userId, null),
            ),
          ),
      },
    ],
    projectProvisioners: [
      {
        provision: (project) => insertProjectCalendar(project.id, project.name, project.createdBy),
      },
    ],
    demoContent: [
      {
        count: Effect.flatMap(Effect.service(CalendarReads), (reads) => reads.countEvents()),
        seed: seedCalendar,
      },
    ],
    // An edited occurrence names its series; both go once neither is live.
    itemLinks: [{ table: "events", parent: "recurrence_parent_id", child: "id" }],
    jobs: [
      {
        definition: calendarReminderJob,
        run: (data: typeof calendarReminderJob.schema.Type) => calendarReminder.execute(data),
      },
    ],
  },
})
