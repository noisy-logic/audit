/**
 * What an assistant may do with the calendar, as plain functions on the calendar's service: list
 * a person's events, read one, and propose an event that the person accepts before it is made. They hold
 * the rules the built-in assistant's `list_events` and `create_event` tools had;
 * `calendarAssistantTools` offers them to the assistant component through `assistant.tools`.
 */
import type { AssistantToolInfo, AssistantToolProvider } from "@audit/component-assistant/tools"
import type { Person } from "@audit/component-sdk/server"
import { type CalendarService, MAX_WINDOW_MS } from "./calendar.ts"
import { notFound } from "./http/respond.ts"
import { descriptionText } from "./text.ts"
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

/** The calendar's tools as `assistant.tools` offers them to the assistant. */
const TOOLS: ReadonlyArray<AssistantToolInfo> = [
  {
    name: "list_calendars",
    description: "List the calendars the user can see, with their ids.",
    input: { type: "object", properties: {} },
    mode: "read",
  },
  {
    name: "list_events",
    description: "List calendar events in a time range (ISO 8601 dates, at most a year).",
    input: {
      type: "object",
      properties: { from: { type: "string" }, to: { type: "string" } },
      required: ["from", "to"],
    },
    mode: "read",
  },
  {
    name: "get_event",
    description:
      "Get one calendar event by its id: when and where it is, who is invited, what it is scheduled for and its description. Use it to prepare a meeting or suggest an agenda.",
    input: {
      type: "object",
      properties: { eventId: { type: "string" } },
      required: ["eventId"],
    },
    mode: "read",
  },
  {
    name: "create_event",
    description:
      "Propose creating a calendar event in one of the user's calendars. Times are ISO 8601.",
    input: {
      type: "object",
      properties: {
        calendarId: { type: "string" },
        title: { type: "string" },
        startsAt: { type: "string" },
        endsAt: { type: "string" },
      },
      required: ["calendarId", "title", "startsAt", "endsAt"],
    },
    mode: "propose",
  },
]

const text = (input: Record<string, unknown>, field: string): string => {
  const value = input[field]
  if (typeof value !== "string") throw new Invalid(field, "is required")
  return value
}

const objectOf = (input: unknown): Record<string, unknown> =>
  typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}

const eventRequest = (input: unknown): EventRequest => {
  const fields = objectOf(input)
  return {
    calendarId: text(fields, "calendarId"),
    title: text(fields, "title"),
    startsAt: text(fields, "startsAt"),
    endsAt: text(fields, "endsAt"),
  }
}

/**
 * What the calendar implements of `assistant.tools`: its calendars and events as the person sees
 * them, and events proposed in their calendars, made as the assistant once they accept.
 */
export const calendarAssistantTools = (
  calendar: CalendarService,
  /** A member's name, `null` for someone the person may not see. */
  nameOf: (userId: string) => Promise<string | null>,
): AssistantToolProvider => ({
  tools: async () => TOOLS,
  run: async (name, person, input) => {
    switch (name) {
      case "get_event": {
        const event = await calendar.eventOccurrence(
          person.userId,
          text(objectOf(input), "eventId"),
        )
        const invited = await Promise.all(
          event.attendees.map(async (attendee) => ({
            name:
              attendee.principalType === "user"
                ? ((await nameOf(attendee.principalId)) ?? "Someone")
                : "A team",
            response: attendee.response,
          })),
        )
        return {
          kind: "result",
          output: {
            eventId: event.eventId,
            calendarId: event.calendarId,
            title: event.title,
            startsAt: event.startsAt.toISOString(),
            endsAt: event.endsAt.toISOString(),
            allDay: event.allDay,
            location: event.location,
            attendees: invited,
            scheduledFor: event.links.map((link) => ({ kind: link.kind, title: link.title })),
            description: descriptionText(event.description),
          },
          itemIds: [event.eventId, ...event.links.map((link) => link.id)],
        }
      }
      case "list_calendars": {
        const calendars = await calendar.listCalendars(person.userId)
        return {
          kind: "result",
          output: calendars.map((one) => ({ calendarId: one.id, name: one.name })),
          itemIds: calendars.map((one) => one.id),
        }
      }
      case "list_events": {
        const fields = objectOf(input)
        const events = await listEventsAs(calendar, person.userId, {
          from: text(fields, "from"),
          to: text(fields, "to"),
        })
        return {
          kind: "result",
          output: events.map((event) => ({
            eventId: event.eventId,
            calendarId: event.calendarId,
            title: event.title,
            startsAt: event.startsAt.toISOString(),
            endsAt: event.endsAt.toISOString(),
            allDay: event.allDay,
            location: event.location,
          })),
          itemIds: [...new Set(events.map((event) => event.eventId))],
        }
      }
      case "create_event": {
        const proposal = await proposeEvent(calendar, person.userId, eventRequest(input))
        return {
          kind: "proposal",
          summary: proposal.preview.summary,
          fields: proposal.preview.fields,
          input: proposal.input,
          itemIds: [proposal.input.calendarId],
        }
      }
      default:
        throw new Invalid("name", `has no tool ${name}`)
    }
  },
  apply: async (name, person, input) => {
    if (name !== "create_event") throw new Invalid("name", `has no proposal ${name}`)
    const made = await createProposedEvent(calendar, person, eventRequest(input))
    return {
      output: { eventId: made.eventId, title: made.title, startsAt: made.startsAt.toISOString() },
      itemIds: [made.eventId],
    }
  },
})
