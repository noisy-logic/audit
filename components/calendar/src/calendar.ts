/**
 * Calendars and events on the public API. A calendar and each event row are core items (types
 * `calendar` and `event`), so access, links, search, the bin and the audit log work as for tasks
 * and docs; their own fields live in the component's tables.
 *
 * A recurring event is a series row (an RRULE without DTSTART; DTSTART is the series' start in its
 * time zone) plus a row per edited occurrence (`recurrence_parent_id` and `original_start`) and
 * the deleted starts in `exdates`. Attendees and reminders belong to the series; an invited person
 * or team gets a viewer grant on the series and on each of its rows.
 */
import type {
  Acting,
  ComponentQueries,
  ComponentTransaction,
  ItemDetails,
  Person,
  ServerHost,
} from "@audit/component-sdk/server"
import { HttpError, notFound } from "./http/respond.ts"
import { Invalid, isUuid } from "./http/validate.ts"
import { parseIcs, type ParsedEvent } from "./ics.ts"
import {
  countBefore,
  isBoundedRule,
  isOccurrence,
  isValidRule,
  occurrenceStarts,
  withCount,
  withUntil,
  type SeriesTiming,
} from "./recurrence.ts"
import { type CalendarRow, type EventRow, store } from "./store.ts"
import { notificationBody, notificationTitle } from "./words.ts"
import type {
  AttendeeInput,
  CalendarListing,
  CalendarSummary,
  CreateCalendarInput,
  DeleteEventInput,
  DueTask,
  EventInput,
  EventLink,
  ScheduleTarget,
  EventLinkKind,
  EventOccurrence,
  ImportResult,
  ResponseStatus,
  UpdateCalendarInput,
  UpdateEventInput,
} from "./types.ts"

/** The widest window a list of events expands: a year, plus a day for time zones. */
export const MAX_WINDOW_MS = 367 * 24 * 60 * 60 * 1000
/** Per-import limits: one import is one transaction. */
const IMPORT_MAX_EVENTS = 1_000
const IMPORT_MAX_EXDATES = 1_000
/** The most items `host.items.details` reads per call. */
const DETAILS_PER_CALL = 1_000

/**
 * Colours project calendars take by default, the least used first, so a workspace's projects read
 * apart in one calendar. None is red: the app keeps it for late and for danger.
 */
export const CALENDAR_COLORS = [
  "#4338ca",
  "#0d9488",
  "#c2410c",
  "#db2777",
  "#0284c7",
  "#7c3aed",
  "#15803d",
  "#a16207",
] as const

/**
 * The name a project's calendar is made with. While it keeps it (or the older defaults), the list
 * shows the project's current name, so a renamed project renames its calendar; a name a person
 * gives it is theirs and stays.
 */
export const PROJECT_CALENDAR_NAME = "Project calendar"
const FOLLOWS_PROJECT = new Set([PROJECT_CALENDAR_NAME, "Calendar"])
/**
 * The one colour every project calendar was made with before they had their own (and the demo
 * data's). Nobody chose it: such calendars show a colour of `CALENDAR_COLORS` each, until someone
 * picks one.
 */
const OLD_DEFAULT_COLORS = new Set(["#4f46e5", "#22aa66"])

/** The least used of `CALENDAR_COLORS` among `taken`, the first of them on a tie. */
export const nextCalendarColor = (taken: ReadonlyArray<string>): string => {
  const uses = new Map<string, number>(CALENDAR_COLORS.map((color) => [color, 0]))
  for (const color of taken) {
    const key = color.toLowerCase()
    const used = uses.get(key)
    if (used !== undefined) uses.set(key, used + 1)
  }
  let best: string = CALENDAR_COLORS[0]
  for (const color of CALENDAR_COLORS) {
    if ((uses.get(color) ?? 0) < (uses.get(best) ?? 0)) best = color
  }
  return best
}

/** What an event's link kind is in core, and back. */
const LINK_TYPES: Readonly<Record<EventLinkKind, string>> = {
  task: "task",
  doc: "doc",
  thread: "message",
}
const LINK_KINDS: Readonly<Record<string, EventLinkKind>> = {
  task: "task",
  doc: "doc",
  message: "thread",
}

/** What changed, as other components hear it (`calendar:event.changed`) and open tabs reload. */
export interface Announcement {
  readonly topic: "event" | "calendar"
  readonly itemId: string
  readonly data: {
    readonly kind: string
    readonly calendarId: string
    readonly eventId?: string
  }
}

export interface CalendarService {
  readonly listCalendars: (userId: string) => Promise<ReadonlyArray<CalendarListing>>
  /**
   * One event as the person may see it: an edited occurrence itself; a series' next occurrence
   * from `now`, else its last one; a single event as it is. Not found when hidden or deleted.
   */
  readonly eventOccurrence: (userId: string, eventId: string) => Promise<EventOccurrence>
  /** The events scheduled for an item (a task, a doc), each as `eventOccurrence` gives it. */
  readonly linkedEvents: (userId: string, itemId: string) => Promise<ReadonlyArray<EventOccurrence>>
  /** A task or a doc an event may be scheduled for, as the person sees it; not found otherwise. */
  readonly scheduleTarget: (userId: string, itemId: string) => Promise<ScheduleTarget>
  readonly createCalendar: (person: Person, input: CreateCalendarInput) => Promise<CalendarSummary>
  /** The calendar a new project gets, made by the component itself; idempotent. */
  readonly provisionProject: (
    projectId: string,
    name: string,
    creatorId: string | null,
  ) => Promise<void>
  readonly updateCalendar: (
    person: Person,
    calendarId: string,
    patch: UpdateCalendarInput,
  ) => Promise<CalendarSummary>
  readonly deleteCalendar: (person: Person, calendarId: string) => Promise<void>
  readonly occurrences: (
    userId: string,
    from: Date,
    to: Date,
  ) => Promise<ReadonlyArray<EventOccurrence>>
  readonly dueTasks: (
    userId: string,
    from: Date,
    to: Date,
    projectId?: string,
  ) => Promise<ReadonlyArray<DueTask>>
  readonly createEvent: (
    person: Person,
    calendarId: string,
    input: EventInput,
  ) => Promise<EventOccurrence>
  readonly updateEvent: (person: Person, eventId: string, patch: UpdateEventInput) => Promise<void>
  readonly deleteEvent: (person: Person, eventId: string, input: DeleteEventInput) => Promise<void>
  readonly rsvp: (person: Person, eventId: string, response: ResponseStatus) => Promise<void>
  readonly link: (
    person: Person,
    eventId: string,
    kind: EventLinkKind,
    targetId: string,
    linked: boolean,
  ) => Promise<void>
  readonly importIcs: (person: Person, calendarId: string, ics: string) => Promise<ImportResult>
  /** The person's own events' fields for their export, as they may see them. */
  readonly exportEvents: (userId: string) => Promise<ReadonlyArray<Record<string, unknown>>>
}

export interface CalendarHooks {
  /** After a change committed: open tabs and other components hear of it. */
  readonly announce: (announcements: ReadonlyArray<Announcement>) => Promise<void>
  /** Reminders of these series follow their rows again. */
  readonly reschedule: (seriesIds: ReadonlyArray<string>) => Promise<void>
}

const duration = (row: { readonly startsAt: Date; readonly endsAt: Date }) =>
  row.endsAt.getTime() - row.startsAt.getTime()

const timingOf = (row: EventRow): SeriesTiming => ({
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  timezone: row.timezone,
  rrule: row.rrule,
  exdates: row.exdates,
})

const attendeeKey = (attendee: AttendeeInput) => `${attendee.principalType}:${attendee.principalId}`

/** The attendees with each principal listed once. */
const distinctAttendees = (attendees: ReadonlyArray<AttendeeInput>) => [
  ...new Map(attendees.map((attendee) => [attendeeKey(attendee), attendee] as const)).values(),
]

const principal = (attendee: AttendeeInput) =>
  attendee.principalType === "user"
    ? { userId: attendee.principalId }
    : { teamId: attendee.principalId }

/** A date the database stores and the calendar can expand: years 1 to 9999. */
const isStorableDate = (date: Date) => {
  const year = date.getUTCFullYear()
  return Number.isFinite(year) && year >= 1 && year <= 9999
}

/** Refuses times that do not make an event: end before start, a bad rule or time zone. */
export const checkTiming = (input: {
  readonly startsAt: Date
  readonly endsAt: Date
  readonly rrule: string | null
  readonly timezone: string
}): void => {
  if (!isStorableDate(input.startsAt) || !isStorableDate(input.endsAt)) {
    throw new Invalid("startsAt", "is out of range")
  }
  if (input.endsAt.getTime() < input.startsAt.getTime()) {
    throw new Invalid("endsAt", "must not precede the start")
  }
  if (input.rrule !== null && !isValidRule(input.rrule)) {
    throw new Invalid("rrule", "is not a valid recurrence rule")
  }
  if (input.rrule !== null && !isBoundedRule(input.rrule)) {
    throw new Invalid("rrule", "repeating more often than hourly needs COUNT or UNTIL")
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: input.timezone })
  } catch {
    throw new Invalid("timezone", "is not a known time zone")
  }
}

/** Splits a series' rule so it ends before `occurrence`. */
const cutBefore = (series: EventRow, occurrence: Date, before: number) =>
  series.rrule !== null && /(^|;)COUNT=/.test(series.rrule)
    ? withCount(series.rrule, before)
    : withUntil(series.rrule ?? "", new Date(occurrence.getTime() - 1))

export const createCalendarService = (host: ServerHost, hooks: CalendarHooks): CalendarService => {
  const db = store(host.db)

  /** Core's side of items, read in pages the host allows. */
  const detailsOf = async (ids: ReadonlyArray<string>): Promise<Map<string, ItemDetails>> => {
    const found = new Map<string, ItemDetails>()
    const unique = [...new Set(ids)]
    for (let at = 0; at < unique.length; at += DETAILS_PER_CALL) {
      for (const details of await host.items.details(unique.slice(at, at + DETAILS_PER_CALL))) {
        found.set(details.id, details)
      }
    }
    return found
  }

  /** The ids the person may do `action` on, asked in the same pages. */
  const allowedAmong = async (userId: string, action: string, ids: ReadonlyArray<string>) => {
    const allowed = new Set<string>()
    for (let at = 0; at < ids.length; at += DETAILS_PER_CALL) {
      const page = ids.slice(at, at + DETAILS_PER_CALL)
      for (const id of await host.people.allowed(userId, action, page)) allowed.add(id)
    }
    return allowed
  }

  const liveCalendar = async (q: ComponentQueries, id: string) => {
    if (!isUuid(id)) return undefined
    const row = await store(q).calendar(id)
    const [details] = await host.items.details([id])
    return row === undefined || details === undefined || details.deleted
      ? undefined
      : { row, details }
  }

  const liveEvent = async (q: ComponentQueries, id: string) => {
    if (!isUuid(id)) return undefined
    const row = await store(q).event(id)
    const [details] = await host.items.details([id])
    return row === undefined || details === undefined || details.deleted
      ? undefined
      : { row, details }
  }

  /**
   * The person's right to `verb` an item: an item they may not read is not found, one they may
   * read but not change is forbidden, as core answers.
   */
  const requireOn = async (userId: string, type: string, verb: string, id: string) => {
    if (!(await host.people.can(userId, `${type}.read`, id))) throw notFound()
    if (verb !== "read" && !(await host.people.can(userId, `${type}.${verb}`, id))) {
      throw new HttpError(403, "forbidden", `${type}.${verb} needs a higher role`)
    }
  }

  /** Archived projects are read-only, their calendars and events too. */
  const writable = async (userId: string, projectId: string | null) => {
    if (projectId === null) return
    const project = await host.projects.get(userId, projectId)
    if (project?.archived === true) {
      throw new HttpError(403, "forbidden", "This project is archived")
    }
  }

  /**
   * Refuses attendees that name no active member, or no live team the event may invite: a
   * workspace team, or a team of the calendar's own project. Missing and hidden ones answer alike.
   * Those already invited (`kept`) are not checked again, so a person deactivated since does not
   * block changes.
   */
  const checkAttendees = async (
    attendees: ReadonlyArray<AttendeeInput>,
    projectId: string | null,
    kept: ReadonlyArray<AttendeeInput> = [],
  ) => {
    const known = new Set(kept.map(attendeeKey))
    for (const attendee of attendees) {
      if (known.has(attendeeKey(attendee))) continue
      if (attendee.principalType === "user") {
        if ((await host.people.get(attendee.principalId)) === null) {
          throw new Invalid("attendees", "names an unknown person")
        }
        continue
      }
      const team = await host.people.team(attendee.principalId)
      if (team === null || (team.projectId !== null && team.projectId !== projectId)) {
        throw new Invalid("attendees", "names an unknown team")
      }
    }
  }

  /** Invitees read the event rows themselves (series and overrides), not only their calendar. */
  const syncGrants = async (
    tx: ComponentTransaction,
    rowIds: ReadonlyArray<string>,
    before: ReadonlyArray<AttendeeInput>,
    after: ReadonlyArray<AttendeeInput>,
  ) => {
    const kept = new Set(after.map(attendeeKey))
    for (const rowId of rowIds) {
      for (const attendee of before) {
        if (!kept.has(attendeeKey(attendee))) {
          await tx.items.revoke(host.self, rowId, principal(attendee))
        }
      }
      for (const attendee of after) {
        await tx.items.grant(host.self, rowId, principal(attendee), "viewer")
      }
    }
  }

  const replaceAttendees = async (
    tx: ComponentTransaction,
    seriesId: string,
    attendees: ReadonlyArray<AttendeeInput>,
  ) => {
    const q = store(tx)
    const before = await q.attendeesOf([seriesId])
    await q.replaceAttendees(seriesId, attendees)
    await syncGrants(tx, [seriesId, ...(await q.childIds(seriesId))], before, attendees)
  }

  /**
   * Tells the series' invited people (not the one acting) that it was made or changed: those
   * invited by this change (every one, for a new event) that they are invited, the others that it
   * changed.
   */
  const notifyAttendees = async (
    seriesId: string,
    actorId: string,
    title: string,
    invitedBefore: ReadonlySet<string>,
  ) => {
    for (const attendee of await db.attendeesOf([seriesId])) {
      if (attendee.principalType !== "user" || attendee.principalId === actorId) continue
      const person = await host.people.get(attendee.principalId)
      if (person === null) continue
      const kind = invitedBefore.has(attendee.principalId) ? "event_changed" : "event_invited"
      await host.notifications.send({
        userId: attendee.principalId,
        kind,
        itemId: seriesId,
        title: notificationTitle(title),
        body: notificationBody(
          person.locale,
          kind === "event_invited" ? "invited" : "changed",
          undefined,
          notificationTitle(title),
        ),
        path: `/event/${seriesId}`,
        groupKey: `${kind}:${seriesId}`,
      })
    }
  }

  const summary = (row: CalendarRow, details: ItemDetails): CalendarSummary => ({
    ...row,
    version: details.version,
  })

  /** A calendar the person may read, with its row; not found otherwise. */
  const calendarFor = async (userId: string, calendarId: string) => {
    const found = await liveCalendar(host.db, calendarId)
    if (found === undefined) throw notFound()
    await requireOn(userId, "calendar", "read", calendarId)
    return found
  }

  // --- Calendars -------------------------------------------------------------------------------

  const listCalendars = async (userId: string): Promise<ReadonlyArray<CalendarListing>> => {
    const rows = await db.readableCalendars(host.items.readableSql(userId, "c.id"))
    if (rows.length === 0) return []
    const ids = rows.map((row) => row.id)
    // Rights follow the roles of the verbs: an editor's `event.update`, a manager's `settings`.
    const [details, projects, editable, manageable] = await Promise.all([
      detailsOf(ids),
      host.projects.list(userId),
      allowedAmong(userId, "event.update", ids),
      allowedAmong(userId, "calendar.settings", ids),
    ])
    const projectOf = new Map(projects.map((project) => [project.id, project]))
    // Old default colours show as the colours new project calendars would take, one after another.
    const projectRows = rows.filter((row) => row.projectId !== null)
    const taken = projectRows
      .filter((row) => !OLD_DEFAULT_COLORS.has(row.color.toLowerCase()))
      .map((row) => row.color)
    const shownColor = new Map<string, string>()
    for (const row of projectRows.toSorted((a, b) => a.id.localeCompare(b.id))) {
      if (!OLD_DEFAULT_COLORS.has(row.color.toLowerCase())) continue
      const color = nextCalendarColor(taken)
      taken.push(color)
      shownColor.set(row.id, color)
    }
    return rows.flatMap((row) => {
      const found = details.get(row.id)
      if (found === undefined) return []
      const project = row.projectId === null ? undefined : projectOf.get(row.projectId)
      const frozen = project?.archived === true
      const name = project !== undefined && FOLLOWS_PROJECT.has(row.name) ? project.name : row.name
      return [
        {
          ...summary(row, found),
          name,
          color: shownColor.get(row.id) ?? row.color,
          access: {
            edit: !frozen && editable.has(row.id),
            manage: !frozen && manageable.has(row.id),
          },
          projectSlug: project?.slug ?? null,
        },
      ]
    })
  }

  const createCalendar = async (person: Person, input: CreateCalendarInput) => {
    const teamId = input.teamId ?? null
    const projectId = input.projectId ?? null
    if (teamId !== null && projectId !== null) {
      throw new Invalid("projectId", "a calendar belongs to a team or a project, not both")
    }
    if (teamId !== null) {
      if (!(await host.people.holds(person.userId, "teams.manage"))) {
        throw new HttpError(403, "forbidden", "Team calendars need the teams.manage permission")
      }
      if ((await host.people.team(teamId)) === null) throw new Invalid("teamId", "is not a team")
    }
    await writable(person.userId, projectId)
    const id = await host.transaction(async (tx) => {
      const itemId = await tx.items.create(person, {
        type: "calendar",
        title: input.name,
        parentId: projectId,
      })
      await store(tx).insertCalendar({
        id: itemId,
        projectId,
        ownerUserId: teamId === null && projectId === null ? person.userId : null,
        teamId,
        name: input.name,
        color: input.color,
      })
      // A team's calendar is the team's to edit; anyone else's is its maker's to manage.
      await tx.items.grant(
        host.self,
        itemId,
        teamId === null ? { userId: person.userId } : { teamId },
        teamId === null ? "manager" : "editor",
      )
      if (teamId !== null) await tx.items.revoke(host.self, itemId, { userId: person.userId })
      await tx.items.record(person, itemId, "calendar.created", { name: input.name })
      await tx.emit("calendar.changed", { kind: "created", calendarId: itemId })
      return itemId
    })
    await hooks.announce([
      { topic: "calendar", itemId: id, data: { kind: "created", calendarId: id } },
    ])
    const found = await liveCalendar(host.db, id)
    if (found === undefined) throw notFound()
    return summary(found.row, found.details)
  }

  /**
   * The calendar a new project gets: named as its project for as long as nobody renames it (the
   * list follows the project's name), in the colour project calendars use least.
   */
  const provisionProject = async (projectId: string, title: string, creatorId: string | null) => {
    if (await db.projectHasCalendar(projectId)) return
    await host.transaction(async (tx) => {
      // Two deliveries of the same event wait for each other here and the second finds the first.
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [
        `calendar:project:${projectId}`,
      ])
      if (await store(tx).projectHasCalendar(projectId)) return
      const itemId = await tx.items.create(host.self, {
        type: "calendar",
        title,
        parentId: projectId,
      })
      await store(tx).insertCalendar({
        id: itemId,
        projectId,
        ownerUserId: null,
        teamId: null,
        name: PROJECT_CALENDAR_NAME,
        color: nextCalendarColor(await store(tx).projectCalendarColors()),
      })
      if (creatorId !== null) {
        await tx.items.grant(host.self, itemId, { userId: creatorId }, "manager")
      }
    })
  }

  const updateCalendar = async (person: Person, calendarId: string, patch: UpdateCalendarInput) => {
    const found = await liveCalendar(host.db, calendarId)
    if (found === undefined) throw notFound()
    await requireOn(person.userId, "calendar", "settings", calendarId)
    await writable(person.userId, found.row.projectId)
    const name = patch.name ?? found.row.name
    const color = patch.color ?? found.row.color
    await host.transaction(async (tx) => {
      await tx.items.update(
        person,
        calendarId,
        patch.name === undefined ? {} : { title: patch.name },
        { version: patch.version },
      )
      await store(tx).updateCalendar(calendarId, name, color)
      await tx.items.record(person, calendarId, "calendar.updated", { name: patch.name ?? null })
      await tx.emit("calendar.changed", { kind: "updated", calendarId })
    })
    await hooks.announce([
      { topic: "calendar", itemId: calendarId, data: { kind: "updated", calendarId } },
    ])
    const after = await liveCalendar(host.db, calendarId)
    if (after === undefined) throw notFound()
    return summary(after.row, after.details)
  }

  const deleteCalendar = async (person: Person, calendarId: string) => {
    const found = await liveCalendar(host.db, calendarId)
    if (found === undefined) throw notFound()
    await requireOn(person.userId, "calendar", "delete", calendarId)
    await writable(person.userId, found.row.projectId)
    await host.transaction(async (tx) => {
      await tx.items.record(person, calendarId, "calendar.deleted", {})
      // Its events go with it into the bin, under one time.
      await tx.items.remove(person, calendarId)
      await tx.emit("calendar.changed", { kind: "deleted", calendarId })
    })
    await hooks.announce([
      { topic: "calendar", itemId: calendarId, data: { kind: "deleted", calendarId } },
    ])
  }

  // --- Reading events --------------------------------------------------------------------------

  /** The links of series the person may read, by series. */
  const linksOf = async (userId: string, seriesIds: ReadonlyArray<string>) => {
    const references =
      seriesIds.length === 0
        ? []
        : (await host.references.from(userId, seriesIds)).filter(
            (reference) => reference.kind === "scheduled_for" && reference.targetId !== null,
          )
    const targets = new Map<string, EventLink>()
    await Promise.all(
      [...new Set(references.map((reference) => reference.targetId as string))].map(
        async (targetId) => {
          const item = await host.items.get(userId, targetId)
          const kind = item === null ? undefined : LINK_KINDS[item.type]
          if (item !== null && kind !== undefined) {
            targets.set(targetId, { kind, id: targetId, title: item.title })
          }
        },
      ),
    )
    const bySeries = new Map<string, Array<EventLink>>()
    for (const reference of references) {
      const link = targets.get(reference.targetId as string)
      if (link === undefined) continue
      bySeries.set(reference.sourceId, [...(bySeries.get(reference.sourceId) ?? []), link])
    }
    return bySeries
  }

  const eventOccurrence = async (userId: string, eventId: string): Promise<EventOccurrence> => {
    const found = await liveEvent(host.db, eventId)
    if (found === undefined) throw notFound()
    await requireOn(userId, "event", "read", eventId)
    const row = found.row
    const seriesId = row.recurrenceParentId ?? row.id
    const near = async (from: Date) =>
      (await occurrences(userId, from, new Date(from.getTime() + MAX_WINDOW_MS))).filter(
        (occurrence) =>
          occurrence.eventId === eventId ||
          (row.recurrenceParentId === null && occurrence.eventId === seriesId),
      )
    const start = row.startsAt
    const fromNow =
      row.rrule === null ? [] : await near(new Date(Math.max(Date.now(), start.getTime())))
    const picked = fromNow[0] ?? (await near(new Date(start.getTime() - 1)))[0]
    if (picked === undefined) throw notFound()
    return picked
  }

  const scheduleTarget = async (userId: string, itemId: string): Promise<ScheduleTarget> => {
    const item = isUuid(itemId) ? await host.items.get(userId, itemId) : null
    const kind = item === null ? undefined : LINK_KINDS[item.type]
    if (item === null || kind === undefined) throw notFound()
    const task = kind === "task" ? await host.tasks.get(userId, itemId) : null
    return {
      kind,
      id: itemId,
      title: item.title,
      ref: task?.ref ?? null,
      projectId: item.projectId,
    }
  }

  const linkedEvents = async (userId: string, itemId: string) => {
    if (!isUuid(itemId)) return []
    const sources = (await host.references.to(userId, [itemId])).filter(
      (reference) => reference.kind === "scheduled_for",
    )
    const found = await Promise.all(
      [...new Set(sources.map((reference) => reference.sourceId))].map((id) =>
        eventOccurrence(userId, id).catch(() => undefined),
      ),
    )
    return found
      .filter((occurrence) => occurrence !== undefined)
      .toSorted((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
  }

  /**
   * Every occurrence the person may see overlapping `[from, to)`, by start. A series whose rule
   * cannot be expanded shows only its edited occurrences, and is logged, so it cannot fail
   * anyone's calendar. Descriptions come masked for the person.
   */
  const occurrences = async (userId: string, from: Date, to: Date) => {
    const rows = await db.readableEvents(host.items.readableSql(userId, "e.id"), { from, to })
    const details = await detailsOf(rows.map((row) => row.id))
    const series = rows.filter((row) => row.recurrenceParentId === null)
    const seriesIds = series.map((row) => row.id)
    const [attendees, reminders, links] = await Promise.all([
      db.attendeesOf(seriesIds),
      db.remindersOf(seriesIds),
      linksOf(userId, seriesIds),
    ])
    const overlaps = (start: Date, end: Date) =>
      start.getTime() < to.getTime() && end.getTime() > from.getTime()
    const out: Array<EventOccurrence> = []
    for (const row of series) {
      const own = details.get(row.id)
      if (own === undefined) continue
      const shared = {
        attendees: attendees
          .filter((attendee) => attendee.eventId === row.id)
          .map(({ principalType, principalId, response }) => ({
            principalType,
            principalId,
            response,
          })),
        reminders: reminders
          .filter((reminder) => reminder.eventId === row.id)
          .map((reminder) => reminder.minutesBefore),
        links: links.get(row.id) ?? [],
      }
      const occurrence = (
        event: EventRow,
        item: ItemDetails,
        start: Date,
        end: Date,
        override: boolean,
      ): EventOccurrence => ({
        eventId: event.id,
        calendarId: event.calendarId,
        title: item.title === "" ? own.title : item.title,
        occurrenceStart: override ? (event.originalStart ?? event.startsAt) : start,
        startsAt: start,
        endsAt: end,
        allDay: event.allDay,
        timezone: event.timezone,
        rrule: row.rrule,
        isOverride: override,
        location: event.location,
        description: event.description,
        ...shared,
        version: item.version,
        createdBy: item.createdBy,
      })
      const overrides = rows.filter((candidate) => candidate.recurrenceParentId === row.id)
      const byOriginal = new Map(
        overrides.flatMap((override) =>
          override.originalStart === null
            ? []
            : [[override.originalStart.getTime(), override] as const],
        ),
      )
      let starts: ReadonlyArray<Date>
      try {
        starts = occurrenceStarts(timingOf(row), from, to)
      } catch (error) {
        host.log.warn("Skipped a recurring event that could not be expanded", {
          eventId: row.id,
          rrule: row.rrule,
          error: String(error),
        })
        starts = []
      }
      const startTimes = new Set(starts.map((start) => start.getTime()))
      for (const start of starts) {
        const override = byOriginal.get(start.getTime())
        if (override === undefined) {
          out.push(occurrence(row, own, start, new Date(start.getTime() + duration(row)), false))
          continue
        }
        const item = details.get(override.id)
        if (item !== undefined && overlaps(override.startsAt, override.endsAt)) {
          out.push(occurrence(override, item, override.startsAt, override.endsAt, true))
        }
      }
      // An edited occurrence moved into the window from a start outside it.
      for (const override of overrides) {
        if (override.originalStart === null || startTimes.has(override.originalStart.getTime())) {
          continue
        }
        const item = details.get(override.id)
        if (item !== undefined && overlaps(override.startsAt, override.endsAt)) {
          out.push(occurrence(override, item, override.startsAt, override.endsAt, true))
        }
      }
    }
    out.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
    const masked = await host.richText.mask(
      userId,
      out.map((occurrence) => occurrence.description),
    )
    return out.map((occurrence, index) => ({ ...occurrence, description: masked[index] ?? null }))
  }

  const dueTasks = async (userId: string, from: Date, to: Date, projectId?: string) =>
    (
      await host.tasks.due(userId, {
        from,
        to,
        ...(projectId === undefined ? {} : { projectId }),
      })
    ).flatMap((task) =>
      task.dueAt === null
        ? []
        : [
            {
              id: task.id,
              ref: task.ref,
              number: task.number,
              title: task.title,
              projectId: task.projectId,
              dueAt: task.dueAt,
              done: task.done,
              assignees: task.assignees,
            },
          ],
    )

  // --- Writing events --------------------------------------------------------------------------

  /** Inserts an event row and its item, under its calendar. */
  const insertEvent = async (
    tx: ComponentTransaction,
    acting: Acting,
    event: Omit<EventRow, "id">,
    title: string,
    creatorOf?: string,
  ) => {
    const id = await tx.items.create(acting, {
      type: "event",
      title,
      parentId: event.calendarId,
      ...(creatorOf === undefined ? {} : { creatorOf }),
    })
    await store(tx).insertEvent({ ...event, id })
    return id
  }

  /** The edited occurrence of a series at `occurrence`, if there is one. */
  const overrideAt = async (q: ComponentQueries, seriesId: string, occurrence: Date) =>
    (await store(q).overrides(seriesId, occurrence)).find(
      (row) => row.originalStart?.getTime() === occurrence.getTime(),
    )

  /** Refuses an `occurrenceStart` that names no occurrence of the series. */
  const checkOccurrence = async (series: EventRow, occurrence: Date | undefined) => {
    if (occurrence === undefined || series.rrule === null) return
    if (isOccurrence(timingOf(series), occurrence)) return
    if ((await overrideAt(host.db, series.id, occurrence)) !== undefined) return
    throw new Invalid("occurrenceStart", "is not an occurrence of this event")
  }

  const createEvent = async (person: Person, calendarId: string, input: EventInput) => {
    const calendar = await calendarFor(person.userId, calendarId)
    if (!(await host.people.can(person.userId, "event.create", calendarId))) {
      throw new HttpError(403, "forbidden", "event.create needs the editor role")
    }
    await writable(person.userId, calendar.row.projectId)
    checkTiming(input)
    const attendees = distinctAttendees(input.attendees)
    await checkAttendees(attendees, calendar.row.projectId)
    const reminders = [...new Set(input.reminders)]
    const description =
      input.description === null || input.description === undefined
        ? null
        : await host.richText.store(person, input.description)
    const id = await host.transaction(async (tx) => {
      const eventId = await insertEvent(
        tx,
        person,
        {
          calendarId,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          allDay: input.allDay,
          timezone: input.timezone,
          rrule: input.rrule,
          exdates: [],
          recurrenceParentId: null,
          originalStart: null,
          location: input.location,
          description,
        },
        input.title,
      )
      await replaceAttendees(tx, eventId, attendees)
      await store(tx).replaceReminders(eventId, reminders)
      // The assistant writes no history entries of its own; core recorded the creation as its.
      if (person.kind !== "assistant") {
        await tx.items.record(person, eventId, "event.created", { title: input.title })
      }
      await tx.emit("event.changed", { kind: "created", calendarId, eventId })
      return eventId
    })
    await notifyAttendees(id, person.userId, input.title, new Set())
    await hooks.reschedule([id])
    await hooks.announce([
      { topic: "event", itemId: id, data: { kind: "created", calendarId, eventId: id } },
    ])
    return {
      eventId: id,
      calendarId,
      title: input.title,
      occurrenceStart: input.startsAt,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      allDay: input.allDay,
      timezone: input.timezone,
      rrule: input.rrule,
      isOverride: false,
      location: input.location,
      description: input.description ?? null,
      attendees: attendees.map((attendee) => ({ ...attendee, response: "needs_action" as const })),
      reminders,
      version: 1,
      createdBy: person.userId,
      links: [],
    }
  }

  /** Times of one occurrence after a change; the end keeps the duration unless it is given. */
  const resolveTimes = (
    base: { readonly startsAt: Date; readonly endsAt: Date },
    patch: { readonly startsAt?: Date; readonly endsAt?: Date },
  ) => {
    const startsAt = patch.startsAt ?? base.startsAt
    const endsAt =
      patch.endsAt ??
      (patch.startsAt === undefined ? base.endsAt : new Date(startsAt.getTime() + duration(base)))
    return { startsAt, endsAt }
  }

  const updateEvent = async (person: Person, eventId: string, rawPatch: UpdateEventInput) => {
    const found = await liveEvent(host.db, eventId)
    if (found === undefined) throw notFound()
    await requireOn(person.userId, "event", "update", eventId)
    const row = found.row
    const seriesFound =
      row.recurrenceParentId === null ? found : await liveEvent(host.db, row.recurrenceParentId)
    if (seriesFound === undefined) throw notFound()
    const series = seriesFound.row
    if (rawPatch.calendarId !== undefined && rawPatch.calendarId !== row.calendarId) {
      throw new Invalid("calendarId", "moving events between calendars is not supported")
    }
    await checkOccurrence(series, rawPatch.occurrenceStart)
    const calendar = await store(host.db).calendar(series.calendarId)
    const projectId = calendar?.projectId ?? null
    await writable(person.userId, projectId)
    const patch: UpdateEventInput = {
      ...rawPatch,
      ...(rawPatch.description === null || rawPatch.description === undefined
        ? {}
        : {
            description: await host.richText.store(person, rawPatch.description, row.description),
          }),
      ...(rawPatch.attendees === undefined
        ? {}
        : { attendees: distinctAttendees(rawPatch.attendees) }),
      ...(rawPatch.reminders === undefined ? {} : { reminders: [...new Set(rawPatch.reminders)] }),
    }
    const keptAttendees = await db.attendeesOf([series.id])
    if (patch.attendees !== undefined) {
      await checkAttendees(patch.attendees, projectId, keptAttendees)
    }
    const occurrence = new Date(patch.occurrenceStart ?? row.originalStart ?? row.startsAt)
    const recurring = series.rrule !== null
    const edited = recurring ? row : series
    const editedTitle = (recurring ? found : seriesFound).details.title
    const before = {
      title: editedTitle,
      startsAt: recurring ? occurrence : edited.startsAt,
      endsAt: recurring ? new Date(occurrence.getTime() + duration(series)) : edited.endsAt,
      allDay: edited.allDay,
      timezone: edited.timezone,
      rrule: series.rrule,
      location: edited.location,
    }
    const seriesTitle = seriesFound.details.title
    const description = (base: EventRow) =>
      patch.description !== undefined ? patch.description : base.description

    const outcome = await host.transaction(async (tx) => {
      const q = store(tx)
      // Changes of one event wait for each other; the version is checked under the lock.
      await q.lockEvent(eventId)
      const [current] = await tx.items.details([eventId])
      if (current === undefined || current.deleted) throw notFound()
      if (current.version !== patch.version) {
        throw new HttpError(409, "conflict", "This event changed since you loaded it")
      }
      const touched: Array<string> = []
      const rescheduled: Array<string> = []
      let changedId: string
      let notify = false
      if (!recurring) {
        // A single event (or a lone edited occurrence).
        const { startsAt, endsAt } = resolveTimes(series, patch)
        const timezone = patch.timezone ?? series.timezone
        checkTiming({ startsAt, endsAt, rrule: null, timezone })
        await q.updateEvent({
          ...series,
          startsAt,
          endsAt,
          timezone,
          allDay: patch.allDay ?? series.allDay,
          location: patch.location ?? series.location,
          description: description(series),
        })
        await tx.items.update(
          person,
          series.id,
          patch.title === undefined ? {} : { title: patch.title },
        )
        if (patch.attendees !== undefined) await replaceAttendees(tx, series.id, patch.attendees)
        if (patch.reminders !== undefined) await q.replaceReminders(series.id, patch.reminders)
        rescheduled.push(series.id)
        notify = true
        changedId = series.id
      } else if (patch.scope === "this") {
        const existing = await overrideAt(tx, series.id, occurrence)
        const base = existing ?? {
          startsAt: occurrence,
          endsAt: new Date(occurrence.getTime() + duration(series)),
        }
        const { startsAt, endsAt } = resolveTimes(base, patch)
        const timezone = patch.timezone ?? series.timezone
        checkTiming({ startsAt, endsAt, rrule: null, timezone })
        const fields = {
          startsAt,
          endsAt,
          timezone,
          allDay: patch.allDay ?? series.allDay,
          location: patch.location ?? series.location,
          description: description(series),
        }
        if (existing !== undefined) {
          await q.updateEvent({ ...existing, ...fields })
          await tx.items.update(
            person,
            existing.id,
            patch.title === undefined ? {} : { title: patch.title },
          )
          changedId = existing.id
        } else {
          changedId = await insertEvent(
            tx,
            person,
            {
              ...fields,
              calendarId: series.calendarId,
              rrule: null,
              exdates: [],
              recurrenceParentId: series.id,
              originalStart: occurrence,
            },
            patch.title ?? seriesTitle,
          )
          // Invitees read event rows through grants on each row: the override gets the series'.
          await syncGrants(tx, [changedId], [], keptAttendees)
        }
      } else if (patch.scope === "following") {
        const startsAt = patch.startsAt ?? occurrence
        const endsAt = patch.endsAt ?? new Date(startsAt.getTime() + duration(series))
        const rrule = patch.rrule !== undefined ? patch.rrule : series.rrule
        const timezone = patch.timezone ?? series.timezone
        checkTiming({ startsAt, endsAt, rrule, timezone })
        const earlier = countBefore(timingOf(series), occurrence)
        changedId = await insertEvent(
          tx,
          person,
          {
            calendarId: series.calendarId,
            startsAt,
            endsAt,
            allDay: patch.allDay ?? series.allDay,
            timezone,
            rrule,
            location: patch.location ?? series.location,
            description: description(series),
            exdates: series.exdates.filter((d) => d.getTime() >= occurrence.getTime()),
            recurrenceParentId: null,
            originalStart: null,
          },
          patch.title ?? seriesTitle,
          // Still its creator's series: whoever changes it does not come to own it (and delete it).
          series.id,
        )
        const attendees = patch.attendees ?? keptAttendees
        await replaceAttendees(tx, changedId, attendees)
        await q.copyResponses(series.id, changedId)
        await q.replaceReminders(
          changedId,
          patch.reminders ??
            (await q.remindersOf([series.id])).map((reminder) => reminder.minutesBefore),
        )
        await q.reparentOverrides(series.id, changedId, occurrence)
        const moved = await q.childIds(changedId)
        await syncGrants(tx, moved, keptAttendees, attendees)
        if (earlier === 0) {
          await tx.items.remove(host.self, series.id)
        } else {
          await q.updateEvent({
            ...series,
            rrule: cutBefore(series, occurrence, earlier),
            exdates: series.exdates.filter((d) => d.getTime() < occurrence.getTime()),
          })
          touched.push(series.id)
          rescheduled.push(series.id)
        }
        rescheduled.push(changedId)
      } else {
        // Every occurrence: the series moves by the change of the edited occurrence.
        const startDelta =
          patch.startsAt === undefined ? 0 : patch.startsAt.getTime() - occurrence.getTime()
        const endDelta =
          patch.endsAt === undefined
            ? startDelta
            : patch.endsAt.getTime() - (occurrence.getTime() + duration(series))
        const startsAt = new Date(series.startsAt.getTime() + startDelta)
        const endsAt = new Date(series.endsAt.getTime() + endDelta)
        const rrule = patch.rrule !== undefined ? patch.rrule : series.rrule
        const timezone = patch.timezone ?? series.timezone
        checkTiming({ startsAt, endsAt, rrule, timezone })
        await q.updateEvent({
          ...series,
          startsAt,
          endsAt,
          rrule,
          timezone,
          allDay: patch.allDay ?? series.allDay,
          location: patch.location ?? series.location,
          description: description(series),
          exdates: series.exdates.map((d) => new Date(d.getTime() + startDelta)),
        })
        for (const override of await q.overrides(series.id)) {
          if (override.originalStart === null) continue
          await q.updateEvent({
            ...override,
            originalStart: new Date(override.originalStart.getTime() + startDelta),
          })
        }
        await tx.items.update(
          person,
          series.id,
          patch.title === undefined ? {} : { title: patch.title },
        )
        if (patch.attendees !== undefined) await replaceAttendees(tx, series.id, patch.attendees)
        if (patch.reminders !== undefined) await q.replaceReminders(series.id, patch.reminders)
        rescheduled.push(series.id)
        notify = true
        changedId = series.id
      }
      // Rows whose own fields changed without a title change: search reads them again.
      for (const id of touched) await tx.items.update(host.self, id, {})
      await tx.items.record(person, changedId, "event.updated", {
        scope: recurring ? patch.scope : "single",
        ...(recurring ? { seriesId: series.id, occurrenceStart: occurrence.toISOString() } : {}),
        ...(patch.description === undefined ? {} : { descriptionChanged: true }),
        ...(patch.attendees === undefined ? {} : { attendeesChanged: true }),
        changes: changesOf(before, patch),
      })
      await tx.emit("event.changed", {
        kind: "updated",
        calendarId: series.calendarId,
        eventId: changedId,
      })
      return { changedId, rescheduled, notify }
    })
    if (outcome.notify) {
      await notifyAttendees(
        series.id,
        person.userId,
        patch.title ?? seriesTitle,
        new Set(
          keptAttendees
            .filter((attendee) => attendee.principalType === "user")
            .map((attendee) => attendee.principalId),
        ),
      )
    }
    await hooks.reschedule(outcome.rescheduled)
    await hooks.announce([
      {
        topic: "event",
        itemId: outcome.changedId,
        data: { kind: "updated", calendarId: series.calendarId, eventId: outcome.changedId },
      },
    ])
  }

  /**
   * The creator of a series may delete it as an editor (`event.delete_own`); anyone else needs
   * the manager role. An occurrence belongs to whoever made its series.
   */
  const requireDelete = async (userId: string, row: EventRow, seriesCreator: string | null) => {
    if (!(await host.people.can(userId, "event.read", row.id))) throw notFound()
    if (seriesCreator === userId && (await host.people.can(userId, "event.delete_own", row.id))) {
      return
    }
    if (!(await host.people.can(userId, "event.delete", row.id))) {
      throw new HttpError(403, "forbidden", "event.delete needs the manager role")
    }
  }

  const deleteEvent = async (person: Person, eventId: string, input: DeleteEventInput) => {
    const found = await liveEvent(host.db, eventId)
    if (found === undefined) throw notFound()
    const row = found.row
    const seriesFound =
      row.recurrenceParentId === null ? found : await liveEvent(host.db, row.recurrenceParentId)
    if (seriesFound === undefined) throw notFound()
    const series = seriesFound.row
    await requireDelete(person.userId, row, seriesFound.details.createdBy)
    await checkOccurrence(series, input.occurrenceStart)
    const calendar = await store(host.db).calendar(series.calendarId)
    await writable(person.userId, calendar?.projectId ?? null)
    const occurrence = new Date(input.occurrenceStart ?? row.originalStart ?? row.startsAt)
    const rescheduled = await host.transaction(async (tx) => {
      const q = store(tx)
      await q.lockEvent(eventId)
      const [current] = await tx.items.details([eventId])
      if (current === undefined || current.deleted) throw notFound()
      if (current.version !== input.version) {
        throw new HttpError(409, "conflict", "This event changed since you loaded it")
      }
      // Recorded while the series is live: a deleted item's history takes nothing more.
      await tx.items.record(person, series.id, "event.deleted", { scope: input.scope })
      // Its right was checked above: the removals are the component's, as the creator of an
      // event may delete it without the manager role core asks for.
      const out: Array<string> = []
      if (series.rrule === null) {
        await tx.items.remove(host.self, series.id)
      } else if (input.scope === "this") {
        const existing = await overrideAt(tx, series.id, occurrence)
        if (existing !== undefined) await tx.items.remove(host.self, existing.id)
        await q.updateEvent({ ...series, exdates: [...series.exdates, occurrence] })
        await tx.items.update(host.self, series.id, {})
        out.push(series.id)
      } else if (input.scope === "following") {
        for (const override of await q.overrides(series.id, occurrence)) {
          await tx.items.remove(host.self, override.id)
        }
        const earlier = countBefore(timingOf(series), occurrence)
        if (earlier === 0) {
          await tx.items.remove(host.self, series.id)
        } else {
          await q.updateEvent({
            ...series,
            rrule: cutBefore(series, occurrence, earlier),
            exdates: series.exdates.filter((d) => d.getTime() < occurrence.getTime()),
          })
          await tx.items.update(host.self, series.id, {})
          out.push(series.id)
        }
      } else {
        for (const override of await q.overrides(series.id)) {
          await tx.items.remove(host.self, override.id)
        }
        await tx.items.remove(host.self, series.id)
      }
      await tx.emit("event.changed", {
        kind: "deleted",
        calendarId: series.calendarId,
        eventId: series.id,
      })
      return out
    })
    await hooks.reschedule(rescheduled)
    await hooks.announce([
      {
        topic: "event",
        itemId: series.id,
        data: { kind: "deleted", calendarId: series.calendarId, eventId: series.id },
      },
    ])
  }

  const rsvp = async (person: Person, eventId: string, response: ResponseStatus) => {
    const found = await liveEvent(host.db, eventId)
    if (found === undefined) throw notFound()
    // Invitees read the event through their grant: a hidden one is not found, as a missing one.
    await requireOn(person.userId, "event", "read", eventId)
    const seriesId = found.row.recurrenceParentId ?? found.row.id
    const calendar = await store(host.db).calendar(found.row.calendarId)
    await writable(person.userId, calendar?.projectId ?? null)
    await host.transaction(async (tx) => {
      if (!(await store(tx).setResponse(seriesId, person.userId, response))) {
        throw new HttpError(403, "forbidden", "Only invited attendees can respond")
      }
      await tx.items.record(person, seriesId, "event.rsvp_changed", { response })
      await tx.emit("event.changed", {
        kind: "rsvp_changed",
        calendarId: found.row.calendarId,
        eventId: seriesId,
      })
    })
    await hooks.announce([
      {
        topic: "event",
        itemId: seriesId,
        data: { kind: "rsvp_changed", calendarId: found.row.calendarId, eventId: seriesId },
      },
    ])
  }

  /** Schedules the event for a task, doc or thread (`linked`), or takes that back. */
  const link = async (
    person: Person,
    eventId: string,
    kind: EventLinkKind,
    targetId: string,
    linked: boolean,
  ) => {
    const found = await liveEvent(host.db, eventId)
    if (found === undefined) throw notFound()
    await requireOn(person.userId, "event", "update", eventId)
    const seriesId = found.row.recurrenceParentId ?? found.row.id
    const calendar = await store(host.db).calendar(found.row.calendarId)
    await writable(person.userId, calendar?.projectId ?? null)
    // Missing, deleted, of another kind or hidden: the same answer, so nothing about it shows.
    const target = isUuid(targetId) ? await host.items.get(person.userId, targetId) : null
    if (linked && (target === null || target.type !== LINK_TYPES[kind])) throw notFound()
    if (linked && kind === "thread") {
      const message = await host.chat.get(person.userId, targetId)
      if (message === null) throw notFound()
      if (message.threadRootId !== null) {
        throw new HttpError(
          400,
          "invalid",
          "only a thread's root message can be linked",
          "targetId",
        )
      }
    }
    const current = (await host.references.from(person.userId, [seriesId]))
      .filter((reference) => reference.kind === "scheduled_for" && reference.targetId !== null)
      .map((reference) => reference.targetId as string)
    const next = linked
      ? [...new Set([...current, targetId])]
      : current.filter((id) => id !== targetId)
    if (next.length === current.length && (linked ? current.includes(targetId) : true)) return
    await host.transaction(async (tx) => {
      await tx.references.set(person, seriesId, "scheduled_for", next)
      await tx.items.record(person, seriesId, linked ? "event.linked" : "event.unlinked", {
        kind,
        targetId,
      })
      await tx.emit("event.changed", {
        kind: "updated",
        calendarId: found.row.calendarId,
        eventId: seriesId,
      })
    })
    await hooks.announce([
      {
        topic: "event",
        itemId: seriesId,
        data: { kind: "updated", calendarId: found.row.calendarId, eventId: seriesId },
      },
    ])
  }

  /** Refuses an import above the limits, or holding an event `createEvent` would refuse. */
  const checkImport = (items: ReadonlyArray<ParsedEvent>) => {
    if (items.length > IMPORT_MAX_EVENTS) {
      throw new Invalid("ics", `may hold at most ${IMPORT_MAX_EVENTS} events`)
    }
    for (const item of items) {
      if (item.title.length < 1 || item.title.length > 300) {
        throw new Invalid("ics", "needs a title of 1 to 300 characters for every event")
      }
      if (item.exdates.length > IMPORT_MAX_EXDATES) {
        throw new Invalid("ics", `may exclude at most ${IMPORT_MAX_EXDATES} dates per event`)
      }
      const dates = [item.startsAt, item.endsAt, ...item.exdates]
      if (item.recurrenceId !== null) dates.push(item.recurrenceId)
      if (!dates.every(isStorableDate)) throw new Invalid("ics", "holds an invalid date")
    }
  }

  const importIcs = async (person: Person, calendarId: string, ics: string) => {
    const calendar = await calendarFor(person.userId, calendarId)
    if (!(await host.people.can(person.userId, "event.create", calendarId))) {
      throw new HttpError(403, "forbidden", "event.create needs the editor role")
    }
    await writable(person.userId, calendar.row.projectId)
    const items = parseIcs(ics)
    checkImport(items)
    for (const item of items) {
      checkTiming({
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        rrule: item.recurrenceId === null ? item.rrule : null,
        timezone: item.timezone,
      })
    }
    const ids = await host.transaction(async (tx) => {
      const made: Array<string> = []
      const seriesByUid = new Map<string, string>()
      const row = (item: ParsedEvent) => ({
        calendarId,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        allDay: item.allDay,
        timezone: item.timezone,
        location: item.location,
        description: null,
      })
      for (const item of items) {
        if (item.recurrenceId !== null) continue
        const id = await insertEvent(
          tx,
          person,
          {
            ...row(item),
            rrule: item.rrule,
            exdates: item.exdates,
            recurrenceParentId: null,
            originalStart: null,
          },
          item.title,
        )
        if (!seriesByUid.has(item.uid)) seriesByUid.set(item.uid, id)
        made.push(id)
      }
      for (const item of items) {
        if (item.recurrenceId === null) continue
        // An edited occurrence whose series the file lacks stays as an event of its own.
        const parentId = seriesByUid.get(item.uid)
        made.push(
          await insertEvent(
            tx,
            person,
            {
              ...row(item),
              rrule: null,
              exdates: [],
              recurrenceParentId: parentId ?? null,
              originalStart: parentId === undefined ? null : item.recurrenceId,
            },
            item.title,
          ),
        )
      }
      await tx.items.record(person, calendarId, "calendar.imported", { imported: items.length })
      await tx.emit("calendar.changed", { kind: "updated", calendarId })
      return made
    })
    await hooks.announce([
      { topic: "calendar", itemId: calendarId, data: { kind: "updated", calendarId } },
    ])
    return { imported: ids.length }
  }

  const exportEvents = async (userId: string) => {
    const rows = await db.readableEvents(host.items.readableSql(userId, "e.id"))
    const details = await detailsOf(rows.map((row) => row.id))
    const own = rows
      .flatMap((row) => {
        const item = details.get(row.id)
        return item === undefined || item.createdBy !== userId ? [] : [{ row, item }]
      })
      .toSorted((a, b) => a.item.createdAt.getTime() - b.item.createdAt.getTime())
    const masked = await host.richText.mask(
      userId,
      own.map(({ row }) => row.description),
    )
    return own.map(({ row, item }, index) => ({
      id: row.id,
      calendarId: row.calendarId,
      title: item.title,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      allDay: row.allDay,
      timezone: row.timezone,
      location: row.location,
      description: masked[index] ?? null,
      createdAt: item.createdAt,
    }))
  }

  return {
    listCalendars,
    eventOccurrence,
    linkedEvents,
    scheduleTarget,
    createCalendar,
    provisionProject,
    updateCalendar,
    deleteCalendar,
    occurrences,
    dueTasks,
    createEvent,
    updateEvent,
    deleteEvent,
    rsvp,
    link,
    importIcs,
    exportEvents,
  }
}

/** The fields a change set, before and after, as the audit log shows them. */
const changesOf = (
  before: Readonly<Record<string, unknown>>,
  patch: UpdateEventInput,
): Readonly<Record<string, readonly [unknown, unknown]>> =>
  Object.fromEntries(
    Object.entries(before).flatMap(([field, was]) => {
      const now = (patch as unknown as Record<string, unknown>)[field]
      if (now === undefined) return []
      const same =
        was instanceof Date && now instanceof Date ? was.getTime() === now.getTime() : was === now
      return same ? [] : [[field, [was, now] as const]]
    }),
  )
