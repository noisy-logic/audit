/**
 * The calendar's writes and the menus of an event and of a calendar. Each write runs its request,
 * then refreshes the calendar's caches, then its follow-up; a refused request says why in a notice.
 * The menus are data the interface draws: groups of actions, some asking to confirm first.
 */
import type { QueryClient } from "@tanstack/query-core"
import { ApiError, calendarApi, keys } from "./api.ts"
import type { CalendarHost } from "./host.ts"
import type { Translate } from "./i18n.ts"
import type { CalendarSummary, EventOccurrence, EventScope, ResponseStatus } from "../types.ts"

/** Icons the menus name (Lucide's names); the interface draws them. */
export type CalendarActionIcon =
  | "calendar-check"
  | "copy"
  | "external-link"
  | "file-up"
  | "link-2-off"
  | "refresh-cw"
  | "settings"
  | "trash-2"

export interface CalendarAction {
  readonly id: string
  readonly label: string
  readonly icon?: CalendarActionIcon
  readonly variant?: "destructive"
  /** Asked before `run`. */
  readonly confirm?: {
    readonly title: string
    readonly description: string
    readonly confirmLabel: string
  }
  /** Absent with `children`, or when the interface left the action out (no `onOpen`). */
  readonly run?: (() => void) | undefined
  readonly children?: ReadonlyArray<CalendarAction>
}

/** Actions shown together; the interface separates the groups. */
export type CalendarActionGroup = ReadonlyArray<CalendarAction>

/** What the writes need: the host, the page's query cache and its texts. */
export interface CalendarContext {
  readonly host: CalendarHost
  readonly client: QueryClient
  readonly t: Translate
}

/** The sentence for a refused request. */
export const refusal = (t: Translate, error: unknown): string =>
  error instanceof ApiError && error.status === 403
    ? t("refusedForbidden")
    : error instanceof ApiError && error.status === 409
      ? t("refusedConflict")
      : t("refusedOther")

/** Runs one request; then refreshes the calendar's caches, then `after`. */
const runner =
  ({ host, client, t }: CalendarContext) =>
  <T>(request: () => Promise<T>, after?: (result: T) => void): void => {
    void request().then(
      async (result) => {
        await client.invalidateQueries({ queryKey: keys.calendars })
        await client.invalidateQueries({ queryKey: keys.events })
        after?.(result)
      },
      (error: unknown) => host.toast.error(refusal(t, error)),
    )
  }

/** Event writes. The event menu and the event dialog share these, so each request has one place. */
export const eventWrites = (context: CalendarContext) => {
  const { host, t } = context
  const api = calendarApi(host)
  const run = runner(context)
  return {
    /**
     * Deletes the occurrences `scope` names; `onDeleted` runs in the request, before the refresh
     * can remove the view that asked.
     */
    remove: (event: EventOccurrence, scope: EventScope, onDeleted?: () => void) =>
      run(async () => {
        await api.deleteEvent(event.eventId, {
          scope,
          occurrenceStart: event.occurrenceStart,
          version: event.version,
        })
        host.toast.success(t("eventDeleted"))
        onDeleted?.()
      }),
    rsvp: (event: EventOccurrence, response: ResponseStatus) =>
      run(
        () => api.rsvp(event.eventId, response),
        () => host.toast.success(t("rsvpUpdated", { answer: t(answerKey(response)) })),
      ),
  }
}

/** Calendar writes. The calendar menu and the sidebar controls (colour, feed link) share these. */
export const calendarWrites = (context: CalendarContext) => {
  const { host, t } = context
  const api = calendarApi(host)
  const run = runner(context)
  return {
    recolour: (calendar: CalendarSummary, color: string) =>
      run(() => api.updateCalendar(calendar.id, { color, version: calendar.version })),
    /** Issues a new feed link; `onUrl` receives it for callers that display it. */
    regenerateFeed: (onUrl?: (url: string) => void) =>
      run(
        () => api.regenerateFeed(),
        (feed) => {
          onUrl?.(feed.url)
          host.toast.success(t("feedRegenerated"))
        },
      ),
    /** Turns the feed off; its link answers 404 until a new one is generated. */
    disableFeed: (onDisabled?: () => void) =>
      run(async () => {
        await api.disableFeed()
        host.toast.success(t("feedTurnedOff"))
        onDisabled?.()
      }),
    /** `onDeleted` runs in the request: the delete's refetch can remove the caller first. */
    remove: (calendar: CalendarSummary, onDeleted?: () => void) =>
      run(async () => {
        await api.deleteCalendar(calendar.id)
        host.toast.success(t("calendarDeleted"))
        onDeleted?.()
      }),
  }
}

/** Copies a link to one of the calendar's pages and says so. */
const copyPageLink = ({ host, t }: CalendarContext, path: string) =>
  void host.copy(host.pageUrl(path)).then(
    () => host.toast.success(t("linkCopied")),
    () => host.toast.error(t("copyFailed")),
  )

/** The menu of an event occurrence. */
export const eventActions = (
  context: CalendarContext,
  event: EventOccurrence,
  options: { readonly onOpen?: (() => void) | undefined } = {},
): ReadonlyArray<CalendarActionGroup> => {
  const { t } = context
  const events = eventWrites(context)
  const confirm = {
    title: t("deleteTitle", { title: event.title }),
    description: t("deleteEventDescription"),
    confirmLabel: t("delete"),
  }

  // One-off events delete directly; recurring ones ask which occurrences the delete covers.
  const deleteItem: CalendarAction =
    event.rrule === null
      ? {
          id: "delete",
          label: t("delete"),
          icon: "trash-2",
          variant: "destructive",
          confirm,
          run: () => events.remove(event, "all"),
        }
      : {
          id: "delete",
          label: t("delete"),
          icon: "trash-2",
          variant: "destructive",
          children: [
            {
              id: "delete-this",
              label: t("thisEvent"),
              variant: "destructive",
              confirm,
              run: () => events.remove(event, "this"),
            },
            {
              id: "delete-following",
              label: t("thisAndFollowing"),
              variant: "destructive",
              confirm,
              run: () => events.remove(event, "following"),
            },
            {
              id: "delete-all",
              label: t("allInSeries"),
              variant: "destructive",
              confirm,
              run: () => events.remove(event, "all"),
            },
          ],
        }

  return [
    [
      { id: "open", label: t("open"), icon: "external-link", run: options.onOpen },
      {
        id: "rsvp",
        label: t("rsvp"),
        icon: "calendar-check",
        children: [
          { id: "rsvp-accepted", label: t("going"), run: () => events.rsvp(event, "accepted") },
          { id: "rsvp-tentative", label: t("maybe"), run: () => events.rsvp(event, "tentative") },
          { id: "rsvp-declined", label: t("notGoing"), run: () => events.rsvp(event, "declined") },
        ],
      },
    ],
    [
      {
        id: "copy-link",
        label: t("copyLink"),
        icon: "copy",
        run: () => copyPageLink(context, `/event/${event.eventId}`),
      },
    ],
    [deleteItem],
  ]
}

/** The menu of one of the person's calendars. */
export const calendarActions = (
  context: CalendarContext,
  calendar: CalendarSummary,
  options: {
    readonly onEdit?: (() => void) | undefined
    readonly onImport?: (() => void) | undefined
  } = {},
): ReadonlyArray<CalendarActionGroup> => {
  const { t } = context
  const calendars = calendarWrites(context)
  return [
    [
      { id: "settings", label: t("settings"), icon: "settings", run: options.onEdit },
      { id: "import", label: t("importIcs"), icon: "file-up", run: options.onImport },
      {
        id: "regenerate-feed",
        label: t("regenerateFeed"),
        icon: "refresh-cw",
        confirm: {
          title: t("regenerateFeedTitle"),
          description: t("regenerateFeedDescription"),
          confirmLabel: t("regenerate"),
        },
        run: () => calendars.regenerateFeed(),
      },
      {
        id: "disable-feed",
        label: t("turnOffFeed"),
        icon: "link-2-off",
        confirm: {
          title: t("turnOffFeedTitle"),
          description: t("turnOffFeedDescription"),
          confirmLabel: t("turnOff"),
        },
        run: () => calendars.disableFeed(),
      },
    ],
    [
      {
        id: "delete",
        label: t("delete"),
        icon: "trash-2",
        variant: "destructive",
        confirm: {
          title: t("deleteTitle", { title: calendar.name }),
          description: t("deleteCalendarDescription"),
          confirmLabel: t("delete"),
        },
        run: () => calendars.remove(calendar),
      },
    ],
  ]
}

/** The word for an attendee's answer. */
export const answerKey = (response: EventOccurrence["attendees"][number]["response"]) =>
  response === "accepted"
    ? ("going" as const)
    : response === "declined"
      ? ("notGoing" as const)
      : response === "tentative"
        ? ("maybe" as const)
        : ("notAnswered" as const)
