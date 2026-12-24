/**
 * The inbox views: a tab each. `archived` lists archived items, the others the inbox. Kept apart
 * from `lib/inbox.ts` so the route's search validation pulls nothing else into the app shell.
 */
export const INBOX_VIEWS = [
  "all",
  "unread",
  "mentions",
  "assignments",
  "read",
  "archived",
] as const
export type InboxView = (typeof INBOX_VIEWS)[number]

export const isInboxView = (value: unknown): value is InboxView =>
  typeof value === "string" && (INBOX_VIEWS as ReadonlyArray<string>).includes(value)
