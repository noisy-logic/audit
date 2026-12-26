import { useQuery } from "@tanstack/react-query"
import { notificationUnreadCountQuery } from "@audit/web-core/queries"

/** Unread, unarchived notifications; shared by the sidebar, the tab bar and the home page. */
export function useInboxUnreadCount(): number {
  return useQuery(notificationUnreadCountQuery).data ?? 0
}
