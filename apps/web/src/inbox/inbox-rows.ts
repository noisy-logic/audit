import type { TaskId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import { parseTaskRef } from "@audit/domain/projects/refs"
import { formatLocalDay } from "@audit/web-core/format"
import { i18n } from "@audit/web-core/i18n"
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
  timeZone: string,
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

const isoDay = (day: Date) =>
  `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`

/** A day's heading: Today, Yesterday, else the date. */
export const dayLabel = (date: string) => {
  const today = new Date()
  if (date === isoDay(today)) return t`Today`
  if (date === isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)))
    return t`Yesterday`
  return formatLocalDay(i18n.locale, date)
}
