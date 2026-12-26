/**
 * Requests to the calendar's routes (`/api/components/calendar/…`), their errors and the query cache
 * keys. Dates arrive as ISO 8601 text and leave here as `Date`s; requests send them back as text.
 */
import type { CalendarHost } from "./host.ts"
import type {
  CalendarSummary,
  CreateCalendarInput,
  DeleteEventInput,
  DueTask,
  EventInput,
  EventLinkKind,
  EventOccurrence,
  IcalFeed,
  ImportResult,
  ResponseStatus,
  UpdateCalendarInput,
  UpdateEventInput,
} from "../types.ts"

/** A refused request: `status` 0 and `code` "network" when the server could not be reached. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
}

interface ErrorBody {
  readonly error?: { readonly code?: string; readonly message?: string; readonly field?: string }
}

export const request = async <T>(
  host: CalendarHost,
  path: string,
  init?: RequestInit,
): Promise<T> => {
  let response: Response
  try {
    response = await host.fetch(path, init)
  } catch {
    throw new ApiError(0, "network", "")
  }
  if (response.status === 204) return undefined as T
  const body = (await response.json().catch(() => null)) as (T & ErrorBody) | null
  if (!response.ok) {
    const error = body?.error
    throw new ApiError(
      response.status,
      error?.code ?? `http_${response.status}`,
      error?.message ?? "",
      error?.field,
    )
  }
  return body as T
}

const send = <T>(
  host: CalendarHost,
  method: "POST" | "PATCH",
  path: string,
  body?: unknown,
): Promise<T> =>
  request<T>(host, path, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  })

/** The calendar's query keys, all under `["calendar"]`. */
export const keys = {
  all: ["calendar"] as const,
  calendars: ["calendar", "calendars"] as const,
  /** Every window of events, for refreshing them all. */
  events: ["calendar", "events"] as const,
  eventsIn: (from: string, to: string) => ["calendar", "events", from, to] as const,
  /** Every window of due tasks. */
  tasks: ["calendar", "tasks"] as const,
  tasksIn: (from: string, to: string, projectId: string | null) =>
    ["calendar", "tasks", from, to, projectId] as const,
  feed: ["calendar", "feed"] as const,
}

/** A route's answer as it travels: every `Date` is ISO 8601 text. */
type Wire<T> = T extends Date
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Wire<Item>>
    : T extends object
      ? { readonly [K in keyof T]: Wire<T[K]> }
      : T

const occurrenceOf = (wire: Wire<EventOccurrence>): EventOccurrence => ({
  ...wire,
  occurrenceStart: new Date(wire.occurrenceStart),
  startsAt: new Date(wire.startsAt),
  endsAt: new Date(wire.endsAt),
})

/** The calendars the person sees: their own, their teams' and their projects'. */
export const fetchCalendars = (host: CalendarHost): Promise<ReadonlyArray<CalendarSummary>> =>
  request(host, "/calendars")

/** The occurrences in `[from, to)` (ISO instants, at most a year apart) the person may read. */
export const fetchEvents = async (
  host: CalendarHost,
  from: string,
  to: string,
): Promise<ReadonlyArray<EventOccurrence>> =>
  (
    await request<ReadonlyArray<Wire<EventOccurrence>>>(
      host,
      `/events?${new URLSearchParams({ from, to })}`,
    )
  ).map(occurrenceOf)

/** Tasks due in `[from, to)`, in one project or in all the person reads. */
export const fetchDueTasks = async (
  host: CalendarHost,
  from: string,
  to: string,
  projectId: string | null,
): Promise<ReadonlyArray<DueTask>> => {
  const query = new URLSearchParams({ from, to })
  if (projectId !== null) query.set("projectId", projectId)
  return (await request<ReadonlyArray<Wire<DueTask>>>(host, `/tasks?${query}`)).map((wire) => ({
    ...wire,
    dueAt: new Date(wire.dueAt),
  }))
}

/** Whether the person has a feed address; the address itself is only shown when it is made. */
export const fetchFeed = (host: CalendarHost): Promise<{ readonly enabled: boolean }> =>
  request(host, "/feed")

/** Path of a calendar's `.ics` download, under the calendar's routes. */
export const exportPath = (calendarId: string): string => `/calendars/${calendarId}/export`

/** The calendar's writes, one per route. */
export const calendarApi = (host: CalendarHost) => ({
  createCalendar: (input: CreateCalendarInput) =>
    send<CalendarSummary>(host, "POST", "/calendars", input),
  updateCalendar: (calendarId: string, input: UpdateCalendarInput) =>
    send<CalendarSummary>(host, "PATCH", `/calendars/${calendarId}`, input),
  deleteCalendar: (calendarId: string) =>
    send<void>(host, "POST", `/calendars/${calendarId}/delete`),
  importIcs: (calendarId: string, ics: string) =>
    send<ImportResult>(host, "POST", `/calendars/${calendarId}/import`, { ics }),
  createEvent: async (calendarId: string, input: EventInput) =>
    occurrenceOf(
      await send<Wire<EventOccurrence>>(host, "POST", `/calendars/${calendarId}/events`, input),
    ),
  updateEvent: (eventId: string, input: UpdateEventInput) =>
    send<void>(host, "PATCH", `/events/${eventId}`, input),
  deleteEvent: (eventId: string, input: DeleteEventInput) =>
    send<void>(host, "POST", `/events/${eventId}/delete`, input),
  rsvp: (eventId: string, response: ResponseStatus) =>
    send<void>(host, "POST", `/events/${eventId}/rsvp`, { response }),
  link: (eventId: string, kind: EventLinkKind, targetId: string) =>
    send<void>(host, "POST", `/events/${eventId}/links`, { kind, targetId }),
  unlink: (eventId: string, kind: EventLinkKind, targetId: string) =>
    send<void>(host, "POST", `/events/${eventId}/links/unlink`, { kind, targetId }),
  /** A new feed address; the one before stops working. */
  regenerateFeed: () => send<IcalFeed>(host, "POST", "/feed"),
  /** No feed address: the last one answers 404 until a new one is made. */
  disableFeed: () => send<void>(host, "POST", "/feed/disable"),
})
