/**
 * Event reminders. Each (series, minutes before, occurrence) has at most one queued `reminder` job,
 * by its singleton key. A run checks that its occurrence is still the series' next start and that
 * the reminder still exists before it reminds anyone, so changes and deletions need not find the
 * jobs they make stale. Who was reminded is kept (`reminders_sent`): a run that comes again (a
 * retry, a reschedule) reminds nobody twice.
 */
import type { ServerHost } from "@audit/component-sdk/server"
import { nextOccurrence } from "./recurrence.ts"
import { store } from "./store.ts"
import { notificationBody, notificationTitle } from "./words.ts"

const MINUTE = 60 * 1000
const MAX_SKIPPED_OCCURRENCES = 50

export const REMINDER_JOB = "reminder"

export interface ReminderData {
  readonly eventId: string
  /** The occurrence's start, ISO 8601. */
  readonly startsAt: string
  readonly minutesBefore: number
}

const isReminderData = (data: unknown): data is ReminderData => {
  const value = data as Partial<ReminderData> | null
  return (
    typeof value?.eventId === "string" &&
    typeof value.startsAt === "string" &&
    typeof value.minutesBefore === "number"
  )
}

export interface Reminders {
  /** Queues the next reminder of each of the series' offsets, after now. */
  readonly schedule: (seriesIds: ReadonlyArray<string>) => Promise<void>
  /**
   * Queues again the reminders the built-in calendar had queued when its data moved here, then
   * forgets them. Safe to repeat: a reminder queued twice reminds nobody twice.
   */
  readonly resumeMoved: () => Promise<void>
  /** A `reminder` job's run. */
  readonly run: (data: unknown) => Promise<void>
}

export const createReminders = (
  host: ServerHost,
  now: () => Date = () => new Date(),
): Reminders => {
  const db = store(host.db)

  /**
   * The series' earliest live start (edited occurrences and deleted starts taken into account)
   * strictly after `after`, or `null`. A rule the library cannot step through schedules nothing
   * from its rule, rather than failing the change that edited it.
   */
  const nextEffectiveStart = async (seriesId: string, after: Date): Promise<Date | null> => {
    const series = await db.event(seriesId)
    const [details] = await host.items.details([seriesId])
    if (series === undefined || details === undefined || details.deleted) return null
    const overrideRows = await db.overrides(seriesId)
    const live = new Set(
      (await host.items.details(overrideRows.map((row) => row.id)))
        .filter((item) => !item.deleted)
        .map((item) => item.id),
    )
    const overrides = overrideRows.filter((row) => live.has(row.id))
    let candidate: Date | null = null
    let cursor = after
    try {
      for (let index = 0; index < MAX_SKIPPED_OCCURRENCES; index++) {
        const occurrence = nextOccurrence(series, cursor)
        if (occurrence === null) break
        const override = overrides.find(
          (row) => row.originalStart?.getTime() === occurrence.getTime(),
        )
        if (override === undefined) {
          candidate = occurrence
          break
        }
        if (override.startsAt.getTime() > after.getTime()) {
          candidate = override.startsAt
          break
        }
        cursor = occurrence
      }
    } catch (error) {
      host.log.warn("Skipped reminders of a recurring event that could not be expanded", {
        eventId: seriesId,
        rrule: series.rrule,
        error: String(error),
      })
      candidate = null
    }
    for (const override of overrides) {
      if (override.startsAt.getTime() <= after.getTime()) continue
      if (candidate === null || override.startsAt.getTime() < candidate.getTime()) {
        candidate = override.startsAt
      }
    }
    return candidate
  }

  const enqueue = async (data: ReminderData) => {
    const fireAt = new Date(new Date(data.startsAt).getTime() - data.minutesBefore * MINUTE)
    const current = now()
    await host.jobs.enqueue(REMINDER_JOB, data, {
      startAfter: fireAt.getTime() > current.getTime() ? fireAt : current,
      singletonKey: `${data.eventId}:${data.minutesBefore}:${new Date(data.startsAt).getTime()}`,
    })
  }

  /** Queues the next reminder of one offset whose time is after `boundary`. */
  const scheduleMinute = async (seriesId: string, minutes: number, boundary: Date) => {
    const start = await nextEffectiveStart(
      seriesId,
      new Date(boundary.getTime() + minutes * MINUTE),
    )
    if (start === null) return
    await enqueue({ eventId: seriesId, startsAt: start.toISOString(), minutesBefore: minutes })
  }

  const resumeMoved = async () => {
    const moved = await host.db.query<{
      event_id: string
      starts_at: Date | string
      minutes_before: number
    }>("select event_id, starts_at, minutes_before from pending_reminders")
    for (const row of moved) {
      await enqueue({
        eventId: row.event_id,
        startsAt: new Date(row.starts_at).toISOString(),
        minutesBefore: row.minutes_before,
      })
      await host.db.query(
        `delete from pending_reminders
         where event_id = $1 and starts_at = $2::timestamptz and minutes_before = $3`,
        [row.event_id, new Date(row.starts_at).toISOString(), row.minutes_before],
      )
    }
  }

  const schedule = async (seriesIds: ReadonlyArray<string>) => {
    for (const reminder of await db.remindersOf(seriesIds)) {
      await scheduleMinute(reminder.eventId, reminder.minutesBefore, now())
    }
  }

  const run = async (data: unknown) => {
    if (!isReminderData(data)) return
    const start = new Date(data.startsAt)
    const effective = await nextEffectiveStart(data.eventId, new Date(start.getTime() - 1))
    if (effective === null || effective.getTime() !== start.getTime()) return
    const reminders = await db.remindersOf([data.eventId])
    if (!reminders.some((reminder) => reminder.minutesBefore === data.minutesBefore)) return
    const [series] = await host.items.details([data.eventId])
    const attendees = await db.attendeesOf([data.eventId])
    // What was kept of occurrences a day before this one: no run of theirs comes any more.
    await host.db.query(
      "delete from reminders_sent where event_id = $1 and starts_at < $2::timestamptz - interval '1 day'",
      [data.eventId, data.startsAt],
    )
    for (const attendee of attendees) {
      if (attendee.principalType !== "user") continue
      const person = await host.people.get(attendee.principalId)
      if (person === null) continue
      const sent = await host.db.query(
        `select 1 from reminders_sent
         where event_id = $1 and starts_at = $2::timestamptz and minutes_before = $3 and user_id = $4`,
        [data.eventId, data.startsAt, data.minutesBefore, attendee.principalId],
      )
      if (sent.length > 0) continue
      // Sent before it is marked: a crash in between sends it again, never not at all, and the
      // inbox folds the same reminder within minutes.
      await host.notifications.send({
        userId: attendee.principalId,
        kind: "event_reminder",
        itemId: data.eventId,
        title: notificationTitle(series?.title ?? ""),
        body: notificationBody(person.locale, "reminder", start),
        path: `/?event=${data.eventId}&date=${data.startsAt.slice(0, 10)}`,
        groupKey: `event_reminder:${data.eventId}:${start.getTime()}:${data.minutesBefore}`,
      })
      await host.db.query(
        `insert into reminders_sent (event_id, starts_at, minutes_before, user_id)
         values ($1, $2::timestamptz, $3, $4) on conflict do nothing`,
        [data.eventId, data.startsAt, data.minutesBefore, attendee.principalId],
      )
    }
    await scheduleMinute(data.eventId, data.minutesBefore, start)
  }

  return { schedule, resumeMoved, run }
}
