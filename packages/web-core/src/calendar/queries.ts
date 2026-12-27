import type { ProjectId } from "@audit/domain/ids"
import type { CalendarQuery } from "@audit/domain/tasks/schema"
import { callApi } from "../api.ts"
import { queryOptions } from "../query.ts"
import { callCalendarApi } from "./api.ts"

/**
 * The calendar's query keys. A project's task calendar (`["calendar", …]`) is one of the views of
 * tasks that task changes make stale (`taskViews`).
 */
export const calendarKeys = {
  tasks: (projectId: ProjectId, query: CalendarQuery) => ["calendar", projectId, query] as const,
  calendars: ["calendars"] as const,
  events: (from: string, to: string) => ["calendar-events", from, to] as const,
}

/** The project's tasks due in the range, as its calendar shows them. */
export const calendarQuery = (projectId: ProjectId, query: CalendarQuery) =>
  queryOptions({
    queryKey: calendarKeys.tasks(projectId, query),
    queryFn: () => callApi((api) => api.tasks.calendar({ params: { projectId }, query })),
  })

export const calendarsQuery = queryOptions({
  queryKey: calendarKeys.calendars,
  queryFn: () => callCalendarApi((api) => api.calendar.calendars()),
})

export const calendarEventsQuery = (from: string, to: string) =>
  queryOptions({
    queryKey: calendarKeys.events(from, to),
    queryFn: () => callCalendarApi((api) => api.calendar.events({ query: { from, to } })),
  })
