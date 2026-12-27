/**
 * What an assistant may do with the calendar, as plain functions on the calendar's service: list
 * a person's events, and propose an event that the person accepts before it is made. They hold
 * the rules the built-in assistant's `list_events` and `create_event` tools had, ready to be
 * offered to an assistant component as its tools.
 */
import type { Person } from "@audit/component-sdk/server"
import { type CalendarService, MAX_WINDOW_MS } from "./calendar.ts"
import { notFound } from "./http/respond.ts"
import { Invalid } from "./http/validate.ts"
import type { EventOccurrence } from "./types.ts"

/** A date the model wrote, as ISO 8601. */
const dateOf = (value: string, field: string): Date => {
  const date = new Date(value)
  if (value.length > 40 || Number.isNaN(date.getTime())) {
    throw new Invalid(field, "is not a valid date")
  }
  return date
}

/** The events `userId` may see from `from` to `to` (at most a year), every occurrence by start. */
export const listEventsAs = async (
  calendar: CalendarService,
  userId: string,
  input: { readonly from: string; readonly to: string },
): Promise<ReadonlyArray<EventOccurrence>> => {
  const from = dateOf(input.from, "from")
  const to = dateOf(input.to, "to")
  if (to.getTime() <= from.getTime()) throw new Invalid("to", "must be after from")
  if (to.getTime() - from.getTime() > MAX_WINDOW_MS) {
    throw new Invalid("to", "may be at most a year after from")
  }
  return calendar.occurrences(userId, from, to)
}

export interface EventRequest {
  readonly calendarId: string
  readonly title: string
  /** ISO 8601. */
  readonly startsAt: string
  readonly endsAt: string
}

/** An event the assistant proposes: what accepting it makes, and what the person is shown. */
export interface EventProposal {
  readonly command: "event.create"
  readonly input: EventRequest
  readonly preview: {
    readonly summary: string
    readonly fields: ReadonlyArray<{ readonly label: string; readonly value: string }>
  }
}

/**
 * Proposes an event in a calendar `userId` may see. Nothing is made: the person accepts it with
 * `createProposedEvent`, which checks their rights again at that moment.
 */
export const proposeEvent = async (
  calendar: CalendarService,
  userId: string,
  request: EventRequest,
): Promise<EventProposal> => {
  const startsAt = dateOf(request.startsAt, "startsAt")
  const endsAt = dateOf(request.endsAt, "endsAt")
  if (request.title.trim().length < 1 || request.title.length > 300) {
    throw new Invalid("title", "must be 1 to 300 characters")
  }
  const found = (await calendar.listCalendars(userId)).find(
    (candidate) => candidate.id === request.calendarId,
  )
  if (found === undefined) throw notFound()
  return {
    command: "event.create",
    input: { ...request, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
    preview: {
      summary: `Create event "${request.title}"`,
      fields: [
        { label: "Calendar", value: found.name },
        { label: "Title", value: request.title },
        { label: "Starts", value: startsAt.toISOString() },
        { label: "Ends", value: endsAt.toISOString() },
      ],
    },
  }
}

/**
 * Makes an accepted proposal as `person` (an assistant acts as `person.assistant()`): a single
 * event in UTC, without attendees or reminders, as the built-in assistant made it.
 */
export const createProposedEvent = (
  calendar: CalendarService,
  person: Person,
  input: EventRequest,
): Promise<EventOccurrence> =>
  calendar.createEvent(person, input.calendarId, {
    title: input.title,
    startsAt: dateOf(input.startsAt, "startsAt"),
    endsAt: dateOf(input.endsAt, "endsAt"),
    allDay: false,
    timezone: "UTC",
    rrule: null,
    location: "",
    description: null,
    attendees: [],
    reminders: [],
  })
