/**
 * The calendar's test host: `@audit/component-sdk/testing`'s host with the calendar's manifest and
 * migrations, and its service over that host. Core's ids its tables point at (people, items) are
 * kept by the host itself.
 */
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"
import { join } from "node:path"
import { type CalendarService, createCalendarService } from "../../src/calendar.ts"

export { member, type TestHost }

const root = join(import.meta.dir, "../..")

export interface CalendarHost {
  readonly host: TestHost
  readonly calendar: CalendarService
  /** The series whose reminders a change asked to schedule again, in order. */
  readonly rescheduled: Array<ReadonlyArray<string>>
}

export const makeCalendarHost = async (): Promise<CalendarHost> => {
  const host = await createTestHost({
    manifest: await readManifest(root),
    migrations: join(root, "migrations"),
  })
  const rescheduled: Array<ReadonlyArray<string>> = []
  const calendar = createCalendarService(host, {
    announce: async () => {},
    reschedule: async (seriesIds) => void rescheduled.push(seriesIds),
  })
  return { host, calendar, rescheduled }
}
