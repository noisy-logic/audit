/**
 * The calendar's test host: `@audit/component-sdk/testing`'s host with the calendar's manifest and
 * migrations, and its service and reminders over that host. Core's ids its tables point at
 * (people, items) are kept by the host itself.
 */
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"
import { join } from "node:path"
import { type CalendarService, createCalendarService } from "../../src/calendar.ts"
import { createFeed, type Feed } from "../../src/feed.ts"
import { createReminders, type Reminders } from "../../src/reminders.ts"
import type { EventInput } from "../../src/types.ts"

export { member, type TestHost }

const root = join(import.meta.dir, "../..")

export interface CalendarHost {
  readonly host: TestHost
  readonly calendar: CalendarService
  readonly reminders: Reminders
  readonly feed: Feed
  /** The series whose reminders a change asked to schedule again, in order. */
  readonly rescheduled: Array<ReadonlyArray<string>>
  /** The clock the reminders and the feed read; tests move it. */
  readonly clock: { now: Date }
}

export const makeCalendarHost = async (): Promise<CalendarHost> => {
  const host = await createTestHost({
    manifest: await readManifest(root),
    migrations: join(root, "migrations"),
  })
  const clock = { now: new Date() }
  const now = () => clock.now
  const reminders = createReminders(host, now)
  const rescheduled: Array<ReadonlyArray<string>> = []
  const calendar = createCalendarService(host, {
    announce: async () => {},
    reschedule: async (seriesIds) => {
      rescheduled.push(seriesIds)
      await reminders.schedule(seriesIds)
    },
  })
  return { host, calendar, reminders, feed: createFeed(host, now), rescheduled, clock }
}

/** An event's input: a half-hour single event on 2 March 2026 at 09:00 UTC, unless overridden. */
export const eventInput = (overrides: Partial<EventInput> = {}): EventInput => ({
  title: "Event",
  startsAt: new Date("2026-03-02T09:00:00Z"),
  endsAt: new Date("2026-03-02T09:30:00Z"),
  allDay: false,
  timezone: "UTC",
  rrule: null,
  location: "",
  description: null,
  attendees: [],
  reminders: [],
  ...overrides,
})
