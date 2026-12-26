/**
 * What the component host accepts from a component, as plain functions with no dependencies, so
 * the server enforces them and a component's tests (through `@audit/component-sdk/rules`) can
 * check against the same rules. Each `…Problem` returns why a value is refused, or `null`.
 */

import { hasCapability } from "../permissions.ts"
import type { WorkspaceRole } from "../roles.ts"

export const MAX_SECRET_BYTES = 64 * 1024
export const MAX_REALTIME_BYTES = 8 * 1024
export const MAX_NOTIFICATION_TITLE = 200
export const MAX_NOTIFICATION_BODY = 2000

const byteLength = (text: string) => new TextEncoder().encode(text).length

export const secretNameProblem = (name: string): string | null =>
  /^[A-Za-z0-9._:-]{1,200}$/.test(name)
    ? null
    : "A secret name is 1 to 200 letters, digits, '.', '_', ':' or '-'"

export const secretValueProblem = (value: string): string | null =>
  byteLength(value) > MAX_SECRET_BYTES ? "A secret is at most 64 KB" : null

/** Job names also go into schedule keys, which pg-boss limits to these characters. */
export const jobNameProblem = (name: string): string | null =>
  /^[A-Za-z0-9_.-]{1,100}$/.test(name)
    ? null
    : `Job names are 1 to 100 letters, digits, "_", "." or "-": ${name}`

export const topicProblem = (topic: string): string | null =>
  /^[A-Za-z0-9._:/-]{1,200}$/.test(topic)
    ? null
    : "A topic is 1 to 200 letters, digits, '.', '_', ':', '/' or '-'"

/** Realtime data travels as JSON of at most 8 KB; `undefined` sends `null`. */
export const realtimeDataProblem = (data: unknown): string | null => {
  const json = data === undefined ? "null" : JSON.stringify(data)
  return json === undefined || byteLength(json) > MAX_REALTIME_BYTES
    ? "Realtime data is JSON of at most 8 KB"
    : null
}

export const trailActionProblem = (action: string): string | null =>
  /^[a-z0-9_.-]{1,64}$/.test(action)
    ? null
    : "An action is 1 to 64 lowercase letters, digits, '.', '_' or '-'"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface NotificationFields {
  readonly userId: string
  readonly title: string
  readonly body?: string | null
  readonly path: string
  readonly groupKey?: string | null
}

export const notificationProblem = (notification: NotificationFields): string | null => {
  const { userId, title, body, path, groupKey } = notification
  if (!UUID.test(userId)) return "userId is not a member id"
  if (title.trim().length === 0 || title.length > MAX_NOTIFICATION_TITLE) {
    return "A notification title is 1 to 200 characters"
  }
  if (body !== undefined && body !== null && body.length > MAX_NOTIFICATION_BODY) {
    return "A notification body is at most 2000 characters"
  }
  if (!/^\/\S{0,499}$/.test(path)) return "A notification path starts with / and has no spaces"
  if (groupKey !== undefined && groupKey !== null && groupKey.length > 200) {
    return "A group key is at most 200 characters"
  }
  return null
}

export const MAX_USER_SEARCH_RESULTS = 50
export const MAX_USER_SEARCH_QUERY = 200

export const userSearchProblem = (query: string, limit: number): string | null => {
  if (query.length > MAX_USER_SEARCH_QUERY) return "A member search is at most 200 characters"
  return Number.isInteger(limit) && limit >= 1 && limit <= MAX_USER_SEARCH_RESULTS
    ? null
    : "A member search returns 1 to 50 people"
}

/**
 * Whether the member directory shows `viewer` the email of member `memberId`: admins and the owner
 * see everyone's, others only their own.
 */
/** Whether someone of this workspace role sees every member's email in the directory. */
export const seesAllEmails = (role: WorkspaceRole): boolean => hasCapability(role, "members.manage")

export const emailVisible = (
  viewer: { readonly id: string; readonly role: WorkspaceRole },
  memberId: string,
): boolean => viewer.id === memberId || seesAllEmails(viewer.role)

/**
 * Whether a member matches a search: the trimmed query, ignoring case, anywhere in their name or,
 * when the viewer may see it (`email` is not `null`), their email. An empty query matches
 * everyone. Results list those whose name or visible email starts with it first, then by name.
 */
export const userMatches = (
  member: { readonly name: string; readonly email: string | null },
  query: string,
): boolean => {
  const text = query.trim().toLowerCase()
  return (
    member.name.toLowerCase().includes(text) ||
    (member.email !== null && member.email.toLowerCase().includes(text))
  )
}
