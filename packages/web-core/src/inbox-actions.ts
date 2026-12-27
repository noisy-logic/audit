/**
 * Inbox writes and the cache patches they and their realtime echoes make. A change shows at once;
 * the server's event for it (in this tab and the person's other tabs) applies the same patch, so
 * it changes nothing twice, and nothing refetches the list. A failed write refetches what it
 * patched, so the list shows the truth again.
 */
import type { NotificationId } from "@audit/domain/ids"
import type { Notification } from "@audit/domain/notifications/schema"
import type { QueryClient } from "@tanstack/query-core"
import { callApi } from "./api.ts"
import { keys } from "./queries.ts"

type List = ReadonlyArray<Notification>

/** Unread notifications of the open inbox among `ids`. */
const unreadAmong = (queryClient: QueryClient, ids: ReadonlySet<string>): number =>
  (queryClient.getQueryData<List>(keys.notificationList(false)) ?? []).filter(
    (item) => ids.has(item.id) && item.readAt === null,
  ).length

/** Takes `count` off the Inbox badge. */
const lowerBadge = (queryClient: QueryClient, count: number) => {
  if (count === 0) return
  queryClient.setQueryData<{ unread: number }>(keys.notificationUnreadCount, (badge) =>
    badge === undefined ? badge : { unread: Math.max(0, badge.unread - count) },
  )
}

/** Marks notifications read in the cache (open inbox and archive) and lowers the badge. */
export const patchRead = (
  queryClient: QueryClient,
  ids: ReadonlySet<string>,
  at: Date = new Date(),
): void => {
  lowerBadge(queryClient, unreadAmong(queryClient, ids))
  for (const archived of [false, true]) {
    queryClient.setQueryData<List>(keys.notificationList(archived), (list) =>
      list?.map((item) =>
        ids.has(item.id) && item.readAt === null ? { ...item, readAt: at } : item,
      ),
    )
  }
}

/**
 * Takes archived notifications out of the open inbox and lowers the badge by the unread ones. The
 * archive, when it was read before, is asked again the next time it shows.
 */
export const patchArchived = (queryClient: QueryClient, ids: ReadonlySet<string>): void => {
  lowerBadge(queryClient, unreadAmong(queryClient, ids))
  queryClient.setQueryData<List>(keys.notificationList(false), (list) =>
    list?.filter((item) => !ids.has(item.id)),
  )
  void queryClient.invalidateQueries({ queryKey: keys.notificationList(true), refetchType: "none" })
}

/** After a failed write: the lists and the badge as the server has them. */
const refresh = (queryClient: QueryClient) =>
  queryClient.invalidateQueries({ queryKey: keys.notifications })

const each = (
  queryClient: QueryClient,
  items: ReadonlyArray<Notification>,
  send: (notificationId: NotificationId) => Promise<unknown>,
) =>
  Promise.all(items.map((item) => send(item.id))).catch(async (error: unknown) => {
    await refresh(queryClient)
    throw error
  })

/** Marks every notification of `items` read, or unread again. */
export const setNotificationsRead = (
  queryClient: QueryClient,
  items: ReadonlyArray<Notification>,
  read: boolean,
): Promise<unknown> => {
  if (read) {
    const unread = items.filter((item) => item.readAt === null)
    patchRead(queryClient, new Set(unread.map((item) => item.id)))
    return each(queryClient, unread, (notificationId) =>
      callApi((api) => api.notifications.read({ params: { notificationId } })),
    )
  }
  const ids = new Set(items.map((item) => item.id))
  const now = items.filter((item) => item.readAt !== null)
  queryClient.setQueryData<{ unread: number }>(keys.notificationUnreadCount, (badge) =>
    badge === undefined || items[0]?.archivedAt != null
      ? badge
      : { unread: badge.unread + now.length },
  )
  for (const archived of [false, true]) {
    queryClient.setQueryData<List>(keys.notificationList(archived), (list) =>
      list?.map((item) => (ids.has(item.id) ? { ...item, readAt: null } : item)),
    )
  }
  return each(queryClient, now, (notificationId) =>
    callApi((api) => api.notifications.unread({ params: { notificationId } })),
  )
}

/** Archives `items`, or brings them back to the inbox. */
export const setNotificationsArchived = (
  queryClient: QueryClient,
  items: ReadonlyArray<Notification>,
  archived: boolean,
): Promise<unknown> => {
  const ids = new Set(items.map((item) => item.id))
  if (archived) {
    patchArchived(queryClient, ids)
    return each(queryClient, items, (notificationId) =>
      callApi((api) => api.notifications.archive({ params: { notificationId } })),
    )
  }
  queryClient.setQueryData<List>(keys.notificationList(true), (list) =>
    list?.filter((item) => !ids.has(item.id)),
  )
  // Back in the inbox, in its place by date: the open list is asked again.
  return each(queryClient, items, (notificationId) =>
    callApi((api) => api.notifications.unarchive({ params: { notificationId } })),
  ).then(() => refresh(queryClient))
}

/** Marks the whole inbox read. */
export const readAllNotifications = (queryClient: QueryClient): Promise<unknown> => {
  const open = queryClient.getQueryData<List>(keys.notificationList(false)) ?? []
  patchRead(queryClient, new Set(open.map((item) => item.id)))
  queryClient.setQueryData<{ unread: number }>(keys.notificationUnreadCount, (badge) =>
    badge === undefined ? badge : { unread: 0 },
  )
  return callApi((api) => api.notifications.readAll()).catch(async (error: unknown) => {
    await refresh(queryClient)
    throw error
  })
}
