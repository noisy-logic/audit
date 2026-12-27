import type { Notification } from "@audit/domain/notifications/schema"
import { parseTaskRef } from "@audit/domain/projects/refs"
import { i18n } from "./i18n.ts"
import { docHref, messageHref, taskHref } from "./entity-links.ts"
import { componentHref } from "./extensions/text.ts"
import type { InboxView } from "./inbox-views.ts"

const text = (payload: Record<string, unknown>, key: string): string | null => {
  const value = payload[key]
  return typeof value === "string" && value.length > 0 ? value : null
}

/**
 * Where a feature's notification kind opens (`registerWebFeature`, `notifications`): `text` reads
 * a string field of the payload. `null` when it has no page to open.
 */
export type NotificationRoute = (
  notification: Notification & { readonly entityId: string },
  text: (key: string) => string | null,
) => string | null

const notificationRoutes = new Map<string, NotificationRoute>()

/**
 * Adds a feature's notification routes by kind until the returned function is called.
 * `registerWebFeature` calls it.
 */
export const registerNotificationRoutes = (
  routes: Readonly<Record<string, NotificationRoute>>,
): (() => void) => {
  const added = Object.entries(routes)
  for (const [kind, route] of added) notificationRoutes.set(kind, route)
  return () => {
    for (const [kind, route] of added)
      if (notificationRoutes.get(kind) === route) notificationRoutes.delete(kind)
  }
}

/**
 * Where opening a notification goes: the exact message (as its thread), the task (at the comment
 * it is about, if any), the doc, where a feature's kind opens, the person who joined or a
 * component's page. `null` when the kind has no page to open.
 */
export const inboxHref = (notification: Notification): string | null => {
  const { payload, kind, entityId } = notification
  // Only component notifications name no entity.
  if (kind === "component" || entityId === null) {
    const componentId = text(payload, "componentId")
    const path = text(payload, "path")
    if (componentId === null || path === null || !path.startsWith("/") || path.startsWith("//"))
      return null
    return componentHref(componentId, path)
  }
  // The server names a task (`ref`) only for a reader who may see its project.
  const ref = text(payload, "ref")
  const task = ref === null ? null : parseTaskRef(ref)
  const commentId = text(payload, "commentId")
  // Without a ref the reader may read the task (its entity) but not see its project, whose name
  // may be confidential: the task opens by its id.
  const path =
    task !== null
      ? taskHref(task.slug, task.number)
      : typeof payload["number"] === "number"
        ? `/t/${entityId}`
        : null
  if (path !== null) {
    return commentId === null ? path : `${path}?comment=${encodeURIComponent(commentId)}`
  }
  // A doc comment mention is on the doc; older ones carried only the comment.
  const docId =
    text(payload, "docId") ?? (kind === "mention" && commentId !== null ? entityId : null)
  if (docId !== null) {
    // The doc page takes the comment from `?comment=` and moves to the project's address.
    const path = docHref(docId, null)
    return commentId === null ? path : `${path}?comment=${encodeURIComponent(commentId)}`
  }
  const channelId = text(payload, "channelId")
  if (channelId !== null) {
    const rootId = text(payload, "rootId")
    if (kind === "thread_reply" && rootId !== null) return messageHref(channelId, rootId)
    // A channel mention's entity is the message itself; DMs name it in the payload.
    if (kind === "mention") return messageHref(channelId, entityId)
    const messageId = text(payload, "messageId")
    return messageId === null ? `/c/${channelId}` : messageHref(channelId, messageId)
  }
  const route = notificationRoutes.get(kind)
  if (route !== undefined) return route({ ...notification, entityId }, (key) => text(payload, key))
  if (kind === "invite_accepted") return `/dm/${entityId}`
  return null
}

/** The line shown under the title: a preview when the server sent one, else nothing. */
export const snippetOf = (notification: Notification): string =>
  text(notification.payload, "preview") ??
  text(notification.payload, "snippet") ??
  // A component's notification carries its own body.
  text(notification.payload, "body") ??
  text(notification.payload, "summary") ??
  ""

/**
 * What the notification is about, as people read it: a task's ref and title (`engineering#12`,
 * `Fix login`), a doc or event title; each `null` when missing. Two parts, drawn apart, so a
 * right-to-left title does not take the ref into its own direction.
 */
export const subjectParts = (
  notification: Notification,
): { readonly ref: string | null; readonly title: string | null } => {
  const { payload } = notification
  // A task of a project the reader may not see goes by its number alone, as on its page.
  const number = payload["number"]
  return {
    ref: text(payload, "ref") ?? (typeof number === "number" ? `#${number}` : null),
    title: text(payload, "title"),
  }
}

const ASSIGNMENT_KINDS: Readonly<Record<string, true>> = {
  task_assigned: true,
  task_unassigned: true,
}

/** Whether a notification belongs in a view (the archived list is fetched on its own). */
export const inView = (notification: Notification, view: InboxView): boolean => {
  switch (view) {
    case "all":
    case "archived":
      return true
    case "unread":
      return notification.readAt === null
    case "read":
      return notification.readAt !== null
    case "mentions":
      return notification.kind === "mention"
    case "assignments":
      return ASSIGNMENT_KINDS[notification.kind] === true
  }
}

/** Notifications for one item (entity, or a component's group key), newest first. */
export interface InboxGroup {
  readonly key: string
  readonly items: ReadonlyArray<Notification>
  readonly latest: Notification
  readonly unread: number
}

/**
 * Groups already-sorted notifications (newest first) by the item they point at. A component
 * notification names no entity: it groups by its group key, so folded ones stay together.
 */
export const groupByItem = (notifications: ReadonlyArray<Notification>): InboxGroup[] => {
  const byItem = new Map<string, Notification[]>()
  for (const notification of notifications) {
    const key = notification.entityId ?? notification.groupKey
    const bucket = byItem.get(key)
    if (bucket === undefined) byItem.set(key, [notification])
    else bucket.push(notification)
  }
  return [...byItem].flatMap(([key, items]) => {
    const [latest] = items
    if (latest === undefined) return []
    return [{ key, items, latest, unread: items.filter((item) => item.readAt === null).length }]
  })
}

/** One day of the inbox: its local date (`YYYY-MM-DD`) and the items whose latest entry is from it. */
export interface InboxDay {
  readonly date: string
  readonly groups: ReadonlyArray<InboxGroup>
}

/** Writes the local calendar date (`YYYY-MM-DD`, as Canadian English does) of an instant in a zone. */
const localDates = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })

/** Splits item groups (newest first) into days by their latest entry, in the reader's time zone. */
export const groupByDay = (groups: ReadonlyArray<InboxGroup>, timeZone: string): InboxDay[] => {
  const localDate = localDates(timeZone)
  const days: Array<{ date: string; groups: InboxGroup[] }> = []
  for (const group of groups) {
    const date = localDate.format(group.latest.createdAt)
    const last = days.at(-1)
    if (last?.date === date) last.groups.push(group)
    else days.push({ date, groups: [group] })
  }
  return days
}

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["week", 7 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
]

/**
 * "3 hours ago" / "vor 3 Stunden" in the UI locale; "now" for anything under a minute. `short` for
 * narrow columns: "3 hr. ago".
 */
export const relativeTime = (
  date: Date,
  now: Date = new Date(),
  style: Intl.RelativeTimeFormatStyle = "long",
): string => {
  const seconds = (date.getTime() - now.getTime()) / 1000
  const formatter = new Intl.RelativeTimeFormat(i18n.locale, { numeric: "auto", style })
  for (const [unit, size] of RELATIVE_UNITS) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.round(seconds / size), unit)
  }
  return formatter.format(0, "second")
}
