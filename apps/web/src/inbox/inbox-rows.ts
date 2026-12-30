import type { TaskId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import { parseTaskRef } from "@audit/domain/projects/refs"
import { addDays, formatDay, today } from "@audit/web-core/time"
import { groupByDay, type InboxGroup } from "@audit/web-core/inbox"
import type { InboxView } from "@audit/web-core/inbox-views"
import { t } from "@lingui/core/macro"

export interface InboxSearch {
  /** Left out: everything in the inbox. */
  readonly view?: Exclude<InboxView, "all">
  /** The item shown beside the list on wide screens: its group key. */
  readonly item?: string
}

/** A line of the virtual list: a day's heading or an item. */
export type Row =
  | { readonly kind: "day"; readonly key: string; readonly date: string }
  | { readonly kind: "item"; readonly key: string; readonly group: InboxGroup }

/** The items by day, newest first, each day under its heading. */
export const inboxRows = (
  groups: ReadonlyArray<InboxGroup>,
  timeZone?: string,
): ReadonlyArray<Row> =>
  groupByDay(groups, timeZone).flatMap((day) => [
    { kind: "day" as const, key: `day:${day.date}`, date: day.date },
    ...day.groups.map((group) => ({ kind: "item" as const, key: group.key, group })),
  ])

/** The comment a notification is about, to open the task at it. */
export const commentOf = (notification: Notification | undefined) => {
  const comment = notification?.payload["commentId"]
  return typeof comment === "string" ? comment : undefined
}

/** The task an item is about, when the person may see it: it can open beside the list. */
export const taskOf = (notification: Notification) => {
  const ref = notification.payload["ref"]
  if (typeof ref !== "string" || notification.entityId === null) return undefined
  const named = parseTaskRef(ref)
  return named === null ? undefined : { id: notification.entityId as string as TaskId, ...named }
}

/** A day's heading: Today, Yesterday, else the weekday and date ("Sat, Dec 27"), with its year when past. */
export const dayLabel = (date: string, now: Date = new Date()) => {
  const current = today(now)
  if (date === current) return t`Today`
  if (date === addDays(current, -1)) return t`Yesterday`
  return formatDay(date, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.slice(0, 4) === current.slice(0, 4) ? {} : { year: "numeric" }),
  })
}
