import { t } from "@lingui/core/macro"
import type {
  CalendarSummary,
  EventOccurrence,
  EventScope,
  ResponseStatus,
} from "@audit/domain/calendar/schema"
import { callCalendarApi } from "./api.ts"
import { calendarKeys } from "./queries.ts"
import { type ActionContext, absoluteHref, copyText, done, runAction } from "../actions/run.ts"
import type { ActionGroup, EntityAction, TargetOf } from "../actions/types.ts"

declare module "../actions/types.ts" {
  /** The calendar's targets: an event occurrence, and a calendar of the person. */
  interface FeatureTargets {
    readonly event: {
      readonly kind: "event"
      readonly event: EventOccurrence
      readonly onOpen?: (() => void) | undefined
    }
    readonly calendar: {
      readonly kind: "calendar"
      readonly calendar: CalendarSummary
      readonly onEdit?: (() => void) | undefined
      readonly onImport?: (() => void) | undefined
    }
  }
}

const invalidateCalendars = (context: ActionContext) => async () => {
  await context.queryClient.invalidateQueries({ queryKey: calendarKeys.calendars })
  await context.queryClient.invalidateQueries({ queryKey: ["calendar-events"] })
}

/** Event writes. The event menu and the event dialog share these, so each request has one place. */
export const eventWrites = (context: ActionContext) => {
  const invalidate = invalidateCalendars(context)
  return {
    /**
     * Deletes the occurrences `scope` names; `onDeleted` runs in the request, before the refresh
     * can remove the view that asked.
     */
    remove: (event: EventOccurrence, scope: EventScope, onDeleted?: () => void) =>
      runAction(
        async () => {
          await callCalendarApi((api) =>
            api.calendar.deleteEvent({
              params: { eventId: event.eventId },
              payload: { scope, occurrenceStart: event.occurrenceStart, version: event.version },
            }),
          )
          done(t`Event deleted`)
          onDeleted?.()
        },
        { invalidate },
      ),
    rsvp: (event: EventOccurrence, response: ResponseStatus) =>
      runAction(
        () =>
          callCalendarApi((api) =>
            api.calendar.rsvp({ params: { eventId: event.eventId }, payload: { response } }),
          ),
        { invalidate, after: () => done(t`RSVP updated`) },
      ),
  }
}

/** Calendar writes. The calendar menu and the sidebar controls (colour, feed link) share these. */
export const calendarWrites = (context: ActionContext) => {
  const invalidate = invalidateCalendars(context)
  return {
    recolour: (calendar: CalendarSummary, color: string) =>
      runAction(
        () =>
          callCalendarApi((api) =>
            api.calendar.updateCalendar({
              params: { calendarId: calendar.id },
              payload: { color, version: calendar.version },
            }),
          ),
        { invalidate },
      ),
    /** Issues a new feed link; `onUrl` receives it for callers that display it. */
    regenerateFeed: (onUrl?: (url: string) => void) =>
      runAction(
        async () => {
          const result = await callCalendarApi((api) => api.calendar.regenerateIcalFeed())
          onUrl?.(result.url)
        },
        { invalidate, after: () => done(t`Feed link regenerated`) },
      ),
    /** Turns the feed off; its link answers 404 until a new one is generated. */
    disableFeed: (onDisabled?: () => void) =>
      runAction(
        async () => {
          await callCalendarApi((api) => api.calendar.disableIcalFeed())
          done(t`Feed link turned off`)
          onDisabled?.()
        },
        { invalidate },
      ),
    /** `onDeleted` runs in the request: the delete's refetch can remove the caller first. */
    remove: (calendar: CalendarSummary, onDeleted?: () => void) =>
      runAction(
        async () => {
          await callCalendarApi((api) =>
            api.calendar.deleteCalendar({ params: { calendarId: calendar.id } }),
          )
          done(t`Calendar deleted`)
          onDeleted?.()
        },
        { invalidate },
      ),
  }
}

export const eventActions = (
  context: ActionContext,
  target: TargetOf<"event">,
): ReadonlyArray<ActionGroup> => {
  const { event } = target
  const events = eventWrites(context)
  const href = `/calendar?event=${event.eventId}`
  const confirm = {
    title: t`Delete “${event.title}”?`,
    description: t`The event is removed from the calendar for everyone.`,
    confirmLabel: t`Delete`,
  }

  // One-off events delete directly; recurring ones ask which occurrences the delete covers.
  const deleteItem: EntityAction =
    event.rrule === null
      ? {
          id: "delete",
          label: t`Delete`,
          icon: "trash-2",
          variant: "destructive",
          confirm,
          run: () => events.remove(event, "all"),
        }
      : {
          id: "delete",
          label: t`Delete`,
          icon: "trash-2",
          variant: "destructive",
          children: [
            {
              id: "delete-this",
              label: t`This event`,
              variant: "destructive",
              confirm,
              run: () => events.remove(event, "this"),
            },
            {
              id: "delete-following",
              label: t`This and following events`,
              variant: "destructive",
              confirm,
              run: () => events.remove(event, "following"),
            },
            {
              id: "delete-all",
              label: t`All events in the series`,
              variant: "destructive",
              confirm,
              run: () => events.remove(event, "all"),
            },
          ],
        }

  return [
    [
      { id: "open", label: t`Open`, icon: "external-link", run: target.onOpen },
      {
        id: "rsvp",
        label: t`RSVP`,
        icon: "calendar-check",
        children: [
          { id: "rsvp-accepted", label: t`Going`, run: () => events.rsvp(event, "accepted") },
          { id: "rsvp-tentative", label: t`Maybe`, run: () => events.rsvp(event, "tentative") },
          { id: "rsvp-declined", label: t`Not going`, run: () => events.rsvp(event, "declined") },
        ],
      },
    ],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "copy",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
    ],
    [deleteItem],
  ]
}

export const calendarActions = (
  context: ActionContext,
  target: TargetOf<"calendar">,
): ReadonlyArray<ActionGroup> => {
  const calendars = calendarWrites(context)
  return [
    [
      { id: "settings", label: t`Settings`, icon: "settings", run: target.onEdit },
      { id: "import", label: t`Import .ics`, icon: "file-up", run: target.onImport },
      {
        id: "regenerate-feed",
        label: t`Regenerate feed link`,
        icon: "refresh-cw",
        confirm: {
          title: t`Regenerate feed link?`,
          description: t`The current feed link stops working.`,
          confirmLabel: t`Regenerate`,
        },
        run: () => calendars.regenerateFeed(),
      },
      {
        id: "disable-feed",
        label: t`Turn off feed link`,
        icon: "link-2-off",
        confirm: {
          title: t`Turn off feed link?`,
          description: t`The current feed link stops working until you generate a new one.`,
          confirmLabel: t`Turn off`,
        },
        run: () => calendars.disableFeed(),
      },
    ],
    [
      {
        id: "delete",
        label: t`Delete`,
        icon: "trash-2",
        variant: "destructive",
        confirm: {
          title: t`Delete “${target.calendar.name}”?`,
          description: t`Its events are deleted with it.`,
          confirmLabel: t`Delete`,
        },
        run: () => calendars.remove(target.calendar),
      },
    ],
  ]
}
