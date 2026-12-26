/** Calendar's API (`CalendarHttpApi`) and its handlers. */
import * as calendarCommands from "@audit/application/calendar/commands"
import * as calendarQueries from "@audit/application/calendar/queries"
import type { CalendarItems, CalendarReads, CalendarStore } from "@audit/application/calendar/ports"
import { CalendarHttpApi } from "@audit/contracts/calendar/api"
import { mountedApi } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

/** What calendar's handlers need: core's services and calendar's own. */
export type CalendarServices = ServerServices | CalendarStore | CalendarReads | CalendarItems

export const calendarApi = mountedApi<typeof CalendarHttpApi, CalendarServices>(CalendarHttpApi, {
  calendar: {
    calendars: () => calendarQueries.listCalendars(),
    createCalendar: ({ payload }) => calendarCommands.createCalendar.execute(payload),
    updateCalendar: ({ params, payload }) =>
      calendarCommands.updateCalendar.execute({ calendarId: params.calendarId, patch: payload }),
    deleteCalendar: ({ params }) =>
      calendarCommands.deleteCalendar.execute({ calendarId: params.calendarId }),
    events: ({ query }) => calendarQueries.listEvents(query),
    createEvent: ({ params, payload }) =>
      calendarCommands.createEvent.execute({ ...payload, calendarId: params.calendarId }),
    updateEvent: ({ params, payload }) =>
      calendarCommands.updateEvent.execute({ eventId: params.eventId, patch: payload }),
    deleteEvent: ({ params, payload }) =>
      calendarCommands.deleteEvent.execute({ eventId: params.eventId, patch: payload }),
    rsvp: ({ params, payload }) =>
      calendarCommands.rsvp.execute({ eventId: params.eventId, response: payload.response }),
    linkEvent: ({ params, payload }) =>
      calendarCommands.linkEvent.execute({
        eventId: params.eventId,
        kind: payload.kind,
        targetId: payload.targetId,
      }),
    unlinkEvent: ({ params, payload }) =>
      calendarCommands.unlinkEvent.execute({
        eventId: params.eventId,
        kind: payload.kind,
        targetId: payload.targetId,
      }),
    importIcs: ({ params, payload }) =>
      calendarCommands.importIcs.execute({ calendarId: params.calendarId, ics: payload.ics }),
    regenerateIcalFeed: () => calendarCommands.regenerateIcalFeed.execute({}),
    disableIcalFeed: () => calendarCommands.disableIcalFeed.execute({}),
  },
})
