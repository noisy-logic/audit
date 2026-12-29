/**
 * The calendar's own tables. Every statement runs on whatever `ComponentQueries` it is given: the
 * component's database, or a transaction that also holds core's changes (`host.transaction`).
 * Dates and lists go in as JSON text so both database clients read them alike.
 */
import type { ComponentQueries } from "@audit/component-sdk/server"
import type { AttendeeInput, ResponseStatus } from "./types.ts"

/** An `events` row: a series, a single event or an edited occurrence of a series. */
export interface EventRow {
  readonly id: string
  readonly calendarId: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly allDay: boolean
  readonly timezone: string
  readonly rrule: string | null
  readonly exdates: ReadonlyArray<Date>
  readonly recurrenceParentId: string | null
  readonly originalStart: Date | null
  readonly location: string
  readonly description: unknown
}

/** A `calendars` row. */
export interface CalendarRow {
  readonly id: string
  readonly projectId: string | null
  readonly ownerUserId: string | null
  readonly teamId: string | null
  readonly name: string
  readonly color: string
}

export interface AttendeeRow extends AttendeeInput {
  readonly eventId: string
  readonly response: ResponseStatus
}

interface RawEvent {
  readonly id: string
  readonly calendar_id: string
  readonly starts_at: Date | string
  readonly ends_at: Date | string
  readonly all_day: boolean
  readonly timezone: string
  readonly rrule: string | null
  readonly exdates: ReadonlyArray<string> | string
  readonly recurrence_parent_id: string | null
  readonly original_start: Date | string | null
  readonly location: string
  readonly description: unknown
}

const date = (value: Date | string): Date => (value instanceof Date ? value : new Date(value))

/** JSON values read back as JSON, whichever client parsed them. */
const json = <T>(value: T | string): T =>
  typeof value === "string" ? (JSON.parse(value) as T) : value

const EVENT_COLUMNS = `id, calendar_id, starts_at, ends_at, all_day, timezone, rrule,
  array_to_json(exdates) as exdates, recurrence_parent_id, original_start, location, description`

const eventRow = (raw: RawEvent): EventRow => ({
  id: raw.id,
  calendarId: raw.calendar_id,
  startsAt: date(raw.starts_at),
  endsAt: date(raw.ends_at),
  allDay: raw.all_day,
  timezone: raw.timezone,
  rrule: raw.rrule,
  exdates: json<ReadonlyArray<string>>(raw.exdates).map((value) => new Date(value)),
  recurrenceParentId: raw.recurrence_parent_id,
  originalStart: raw.original_start === null ? null : date(raw.original_start),
  location: raw.location,
  description: raw.description === null ? null : json(raw.description),
})

const calendarRow = (raw: {
  readonly id: string
  readonly project_id: string | null
  readonly owner_user_id: string | null
  readonly team_id: string | null
  readonly name: string
  readonly color: string
}): CalendarRow => ({
  id: raw.id,
  projectId: raw.project_id,
  ownerUserId: raw.owner_user_id,
  teamId: raw.team_id,
  name: raw.name,
  color: raw.color,
})

const datesJson = (dates: ReadonlyArray<Date>) =>
  JSON.stringify(dates.map((value) => value.toISOString()))

/** `$n` as a timestamptz[] from the JSON list of ISO dates it binds. */
const dateArray = (n: number) =>
  `(select coalesce(array_agg(value::timestamptz order by ordinality), '{}')
    from jsonb_array_elements_text($${n}::text::jsonb) with ordinality)`

export const store = (db: ComponentQueries) => ({
  /** An event row, whatever core says of its item; `undefined` when there is none. */
  event: async (id: string): Promise<EventRow | undefined> => {
    const [row] = await db.query<RawEvent>(`select ${EVENT_COLUMNS} from events where id = $1`, [
      id,
    ])
    return row === undefined ? undefined : eventRow(row)
  },

  /** Takes the row lock of an event, so concurrent changes of it run one after the other. */
  lockEvent: async (id: string): Promise<void> => {
    await db.query("select 1 from events where id = $1 for update", [id])
  },

  events: async (ids: ReadonlyArray<string>): Promise<ReadonlyArray<EventRow>> =>
    ids.length === 0
      ? []
      : (
          await db.query<RawEvent>(
            `select ${EVENT_COLUMNS} from events where id = any($1::uuid[])`,
            [ids],
          )
        ).map(eventRow),

  /**
   * Rows the person may read now (live items only). With a window: the single events overlapping
   * it, and every series and edited occurrence (their occurrences may fall into it).
   */
  readableEvents: async (
    readable: string,
    window?: { readonly from: Date; readonly to: Date },
  ): Promise<ReadonlyArray<EventRow>> =>
    (
      await db.query<RawEvent>(
        window === undefined
          ? `select ${EVENT_COLUMNS} from events e where ${readable}`
          : `select ${EVENT_COLUMNS} from events e
             where (e.rrule is not null or e.recurrence_parent_id is not null
               or (e.starts_at < $2::timestamptz and e.ends_at > $1::timestamptz))
               and ${readable}`,
        window === undefined ? [] : [window.from.toISOString(), window.to.toISOString()],
      )
    ).map(eventRow),

  /** Edited occurrences of a series, with an original start at or after `from` if given. */
  overrides: async (seriesId: string, from?: Date): Promise<ReadonlyArray<EventRow>> =>
    (
      await db.query<RawEvent>(
        `select ${EVENT_COLUMNS} from events
         where recurrence_parent_id = $1 and ($2::timestamptz is null or original_start >= $2::timestamptz)`,
        [seriesId, from?.toISOString() ?? null],
      )
    ).map(eventRow),

  insertEvent: async (event: EventRow): Promise<void> => {
    await db.query(
      `insert into events (id, calendar_id, starts_at, ends_at, all_day, timezone, rrule, exdates,
         recurrence_parent_id, original_start, location, description)
       values ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6, $7, ${dateArray(8)}, $9,
         $10::timestamptz, $11, $12::text::jsonb)`,
      [
        event.id,
        event.calendarId,
        event.startsAt.toISOString(),
        event.endsAt.toISOString(),
        event.allDay,
        event.timezone,
        event.rrule,
        datesJson(event.exdates),
        event.recurrenceParentId,
        event.originalStart?.toISOString() ?? null,
        event.location,
        event.description === null || event.description === undefined
          ? null
          : JSON.stringify(event.description),
      ],
    )
  },

  /** Writes the row as given: callers pass the whole row with their changes. */
  updateEvent: async (event: EventRow): Promise<void> => {
    await db.query(
      `update events set starts_at = $2::timestamptz, ends_at = $3::timestamptz, all_day = $4,
         timezone = $5, rrule = $6, exdates = ${dateArray(7)}, original_start = $8::timestamptz,
         location = $9, description = $10::text::jsonb, recurrence_parent_id = $11
       where id = $1`,
      [
        event.id,
        event.startsAt.toISOString(),
        event.endsAt.toISOString(),
        event.allDay,
        event.timezone,
        event.rrule,
        datesJson(event.exdates),
        event.originalStart?.toISOString() ?? null,
        event.location,
        event.description === null || event.description === undefined
          ? null
          : JSON.stringify(event.description),
        event.recurrenceParentId,
      ],
    )
  },

  /** Moves the overrides of one series from `from` on to another series. */
  reparentOverrides: async (fromSeries: string, toSeries: string, from: Date): Promise<void> => {
    await db.query(
      `update events set recurrence_parent_id = $2
       where recurrence_parent_id = $1 and original_start >= $3::timestamptz`,
      [fromSeries, toSeries, from.toISOString()],
    )
  },

  /** Ids of every override row of a series, whatever core says of their items. */
  childIds: async (seriesId: string): Promise<ReadonlyArray<string>> =>
    (
      await db.query<{ id: string }>("select id from events where recurrence_parent_id = $1", [
        seriesId,
      ])
    ).map((row) => row.id),

  calendar: async (id: string): Promise<CalendarRow | undefined> => {
    const [row] = await db.query<Parameters<typeof calendarRow>[0]>(
      "select id, project_id, owner_user_id, team_id, name, color from calendars where id = $1",
      [id],
    )
    return row === undefined ? undefined : calendarRow(row)
  },

  calendars: async (ids: ReadonlyArray<string>): Promise<ReadonlyArray<CalendarRow>> =>
    ids.length === 0
      ? []
      : (
          await db.query<Parameters<typeof calendarRow>[0]>(
            "select id, project_id, owner_user_id, team_id, name, color from calendars where id = any($1::uuid[])",
            [ids],
          )
        ).map(calendarRow),

  readableCalendars: async (readable: string): Promise<ReadonlyArray<CalendarRow>> =>
    (
      await db.query<Parameters<typeof calendarRow>[0]>(
        `select id, project_id, owner_user_id, team_id, name, color from calendars c where ${readable}`,
      )
    ).map(calendarRow),

  insertCalendar: async (calendar: CalendarRow): Promise<void> => {
    await db.query(
      `insert into calendars (id, project_id, owner_user_id, team_id, name, color)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        calendar.id,
        calendar.projectId,
        calendar.ownerUserId,
        calendar.teamId,
        calendar.name,
        calendar.color,
      ],
    )
  },

  updateCalendar: async (id: string, name: string, color: string): Promise<void> => {
    await db.query("update calendars set name = $2, color = $3 where id = $1", [id, name, color])
  },

  /** The colours of the workspace's project calendars, for the next one to take another. */
  projectCalendarColors: async (): Promise<ReadonlyArray<string>> =>
    (
      await db.query<{ color: string }>("select color from calendars where project_id is not null")
    ).map((row) => row.color),

  /** Whether the project has a calendar, in the bin or not. */
  projectHasCalendar: async (projectId: string): Promise<boolean> =>
    (await db.query("select 1 from calendars where project_id = $1 limit 1", [projectId])).length >
    0,

  attendeesOf: async (seriesIds: ReadonlyArray<string>): Promise<ReadonlyArray<AttendeeRow>> =>
    seriesIds.length === 0
      ? []
      : (
          await db.query<{
            event_id: string
            principal_type: "user" | "team"
            principal_id: string
            response: ResponseStatus
          }>(
            `select event_id, principal_type, principal_id, response from event_attendees
             where event_id = any($1::uuid[]) order by principal_type, principal_id`,
            [seriesIds],
          )
        ).map((row) => ({
          eventId: row.event_id,
          principalType: row.principal_type,
          principalId: row.principal_id,
          response: row.response,
        })),

  /**
   * Sets a series' attendees: removes those not listed, adds the new ones as `needs_action` and
   * keeps the answer of those already invited.
   */
  replaceAttendees: async (
    seriesId: string,
    attendees: ReadonlyArray<AttendeeInput>,
  ): Promise<void> => {
    const keys = attendees.map((a) => `${a.principalType}:${a.principalId}`)
    await db.query(
      `delete from event_attendees
       where event_id = $1 and not (principal_type || ':' || principal_id = any($2::text[]))`,
      [seriesId, keys],
    )
    for (const attendee of attendees) {
      await db.query(
        `insert into event_attendees (event_id, principal_type, principal_id) values ($1, $2, $3)
         on conflict do nothing`,
        [seriesId, attendee.principalType, attendee.principalId],
      )
    }
  },

  /** Copies the answers of one series' attendees to the same attendees of another. */
  copyResponses: async (fromSeries: string, toSeries: string): Promise<void> => {
    await db.query(
      `update event_attendees t set response = f.response
       from event_attendees f
       where f.event_id = $1 and t.event_id = $2 and f.response <> 'needs_action'
         and t.principal_type = f.principal_type and t.principal_id = f.principal_id`,
      [fromSeries, toSeries],
    )
  },

  setResponse: async (seriesId: string, userId: string, response: ResponseStatus) =>
    (
      await db.query(
        `update event_attendees set response = $3
         where event_id = $1 and principal_type = 'user' and principal_id = $2 returning 1`,
        [seriesId, userId, response],
      )
    ).length > 0,

  remindersOf: async (
    seriesIds: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<{ readonly eventId: string; readonly minutesBefore: number }>> =>
    seriesIds.length === 0
      ? []
      : (
          await db.query<{ event_id: string; minutes_before: number }>(
            `select event_id, minutes_before from event_reminders
             where event_id = any($1::uuid[]) order by minutes_before`,
            [seriesIds],
          )
        ).map((row) => ({ eventId: row.event_id, minutesBefore: row.minutes_before })),

  replaceReminders: async (seriesId: string, minutes: ReadonlyArray<number>): Promise<void> => {
    await db.query("delete from event_reminders where event_id = $1", [seriesId])
    for (const value of minutes) {
      await db.query("insert into event_reminders (event_id, minutes_before) values ($1, $2)", [
        seriesId,
        value,
      ])
    }
  },

  /** Series that have reminders, for scheduling them again. */
  seriesWithReminders: async (): Promise<ReadonlyArray<string>> =>
    (
      await db.query<{ event_id: string }>(
        `select distinct r.event_id from event_reminders r
         join events e on e.id = r.event_id where e.recurrence_parent_id is null`,
      )
    ).map((row) => row.event_id),
})
