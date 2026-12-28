/**
 * What a new event scheduled for a task or a doc starts from: the item's title, ref and project
 * (`GET /schedule/:id`), and the calendar it goes to, the item's project's.
 */
import type { CalendarListing, EventLinkKind, ScheduleTarget } from "../types.ts"
import { request } from "./api.ts"
import type { CalendarHost } from "./host.ts"

export const fetchScheduleTarget = (host: CalendarHost, itemId: string): Promise<ScheduleTarget> =>
  request<ScheduleTarget>(host, `/schedule/${itemId}`)

/** `task:<id>` or `doc:<id>` of an address (`?link=`), else `undefined`. */
export const parseLink = (
  value: string | null,
): { readonly kind: EventLinkKind; readonly id: string } | undefined => {
  const [kind, id] = (value ?? "").split(":")
  return (kind === "task" || kind === "doc" || kind === "thread") && id !== undefined && id !== ""
    ? { kind, id }
    : undefined
}

/**
 * The calendar an event for `target` goes to: its project's, else the person's own, else the
 * first they may add to. `undefined` when they may add to none.
 */
export const calendarFor = (
  target: Pick<ScheduleTarget, "projectId"> | undefined,
  calendars: ReadonlyArray<CalendarListing>,
  userId: string | undefined,
): string | undefined => {
  const writable = calendars.filter((calendar) => calendar.access.edit)
  return (
    (target?.projectId == null
      ? undefined
      : writable.find((calendar) => calendar.projectId === target.projectId)) ??
    writable.find((calendar) => calendar.ownerUserId !== null && calendar.ownerUserId === userId) ??
    writable[0]
  )?.id
}

/** How the form names the item: `engineering#12 Review data retention`, or the title alone. */
export const targetLabel = (target: Pick<ScheduleTarget, "ref" | "title">): string =>
  target.ref === null ? target.title : `${target.ref} ${target.title}`
