/**
 * What the calendar's routes take and answer, shared by its server and its browser modules. Dates
 * travel as ISO 8601 text; rich text (`description`) is the editor's JSON.
 */

export type ResponseStatus = "needs_action" | "accepted" | "declined" | "tentative"
export const RESPONSE_STATUSES: ReadonlyArray<ResponseStatus> = [
  "needs_action",
  "accepted",
  "declined",
  "tentative",
]

export type PrincipalType = "user" | "team"

export interface AttendeeInput {
  readonly principalType: PrincipalType
  /** A member's or a team's id. */
  readonly principalId: string
}

export interface Attendee extends AttendeeInput {
  readonly response: ResponseStatus
}

/** A calendar: a project's (`projectId`), a team's (`teamId`) or a person's own (`ownerUserId`). */
export interface CalendarSummary {
  readonly id: string
  readonly projectId: string | null
  readonly ownerUserId: string | null
  readonly teamId: string | null
  readonly name: string
  readonly color: string
  readonly version: number
}

/**
 * What the person may do in a calendar, as the server would answer: `edit` adds, changes and
 * deletes their own events (editor); `manage` also deletes anyone's and changes the calendar
 * (manager). Nothing in an archived project's calendar.
 */
export interface CalendarAccess {
  readonly edit: boolean
  readonly manage: boolean
}

/** A calendar as the person's list has it. */
export interface CalendarListing extends CalendarSummary {
  readonly access: CalendarAccess
  /** The address of a project calendar's project (`/p/<slug>`). */
  readonly projectSlug: string | null
}

/** Someone an event may invite: a member or a team the person may see. */
export interface Invitable {
  readonly type: "user" | "team"
  readonly id: string
  readonly name: string
  /** A team's project, `null` for a workspace team and for members. */
  readonly projectId: string | null
}

export interface CreateCalendarInput {
  readonly name: string
  readonly color: string
  /** A team calendar; not with `projectId`. Needs the `teams.manage` permission. */
  readonly teamId?: string | null
  /** A project calendar, inside the project; not with `teamId`. */
  readonly projectId?: string
}

export interface UpdateCalendarInput {
  readonly name?: string
  readonly color?: string
  readonly version: number
}

/** Which occurrences of a recurring event a change or deletion covers. */
export type EventScope = "this" | "following" | "all"

export interface EventInput {
  readonly title: string
  readonly startsAt: Date
  readonly endsAt: Date
  readonly allDay: boolean
  /** An IANA time zone; a recurring event repeats at the same wall-clock time there. */
  readonly timezone: string
  /** An RRULE without DTSTART, such as `FREQ=WEEKLY;BYDAY=MO`. */
  readonly rrule: string | null
  readonly location: string
  readonly description: unknown
  readonly attendees: ReadonlyArray<AttendeeInput>
  /** Minutes before each occurrence, 0 to 10080. */
  readonly reminders: ReadonlyArray<number>
}

export interface UpdateEventInput {
  readonly scope: EventScope
  /** The occurrence being changed, for a recurring event. */
  readonly occurrenceStart?: Date
  readonly calendarId?: string
  readonly title?: string
  readonly startsAt?: Date
  readonly endsAt?: Date
  readonly allDay?: boolean
  readonly timezone?: string
  readonly rrule?: string | null
  readonly location?: string
  readonly description?: unknown
  readonly attendees?: ReadonlyArray<AttendeeInput>
  readonly reminders?: ReadonlyArray<number>
  readonly version: number
}

export interface DeleteEventInput {
  readonly scope: EventScope
  readonly occurrenceStart?: Date
  readonly version: number
}

/** What an event may be scheduled for: a task, a doc, or a chat thread (its root message). */
export type EventLinkKind = "task" | "doc" | "thread"
export const EVENT_LINK_KINDS: ReadonlyArray<EventLinkKind> = ["task", "doc", "thread"]

/** A linked item the viewer may read; links to anything else are left out. */
export interface EventLink {
  readonly kind: EventLinkKind
  readonly id: string
  readonly title: string
}

/** One occurrence (or a single event) in the window asked for. */
export interface EventOccurrence {
  readonly eventId: string
  readonly calendarId: string
  readonly title: string
  /** The start the occurrence has in its series; for a single event, its start. */
  readonly occurrenceStart: Date
  readonly startsAt: Date
  readonly endsAt: Date
  readonly allDay: boolean
  readonly timezone: string
  readonly rrule: string | null
  readonly isOverride: boolean
  readonly location: string
  readonly description: unknown
  readonly attendees: ReadonlyArray<Attendee>
  readonly reminders: ReadonlyArray<number>
  readonly version: number
  readonly createdBy: string | null
  readonly links: ReadonlyArray<EventLink>
}

/** What a new event is scheduled for, with what the form fills in from it. */
export interface ScheduleTarget extends EventLink {
  /** A task's `engineering#34`; `null` for a doc, or when the person may not see its project. */
  readonly ref: string | null
  /** Its project, whose calendar the event goes to. */
  readonly projectId: string | null
}

/** A task due in the window, as the calendar shows it beside the events. */
export interface DueTask {
  readonly id: string
  /** `engineering#34`; `null` when the person may not see the task's project. */
  readonly ref: string | null
  readonly number: number
  readonly title: string
  readonly projectId: string
  readonly dueAt: Date
  readonly done: boolean
  readonly assignees: ReadonlyArray<string>
}

export interface ImportResult {
  readonly imported: number
}

/** The person's feed address; only answered when it is made. */
export interface IcalFeed {
  readonly url: string
}
