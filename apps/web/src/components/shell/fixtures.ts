import type { QueryClient } from "@tanstack/react-query"
import type { ChannelSummary } from "@audit/domain/chat/schema"
import type { Me } from "@audit/domain/identity/schema"
import type { Notification } from "@audit/domain/notifications/schema"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { SearchHit } from "@audit/domain/search/schema"
import { channelsQuery } from "../../lib/chat.ts"
import { notificationsQuery, projectsQuery } from "../../lib/queries.ts"
import { quickFindQuery } from "../../lib/search.ts"

/** Shared data for the shell's component tests. */
export const member = {
  id: "user-1",
  role: "member",
  locale: "en",
  displayName: "Ada Lovelace",
  email: "ada@example.com",
  workspace: { name: "Audit" },
} as unknown as Me

export const admin = { ...member, role: "admin" } as unknown as Me

/** OPS is managed by the viewer, WEB is not. */
export const projects = [
  {
    id: "00000000-0000-4000-8000-0000000000a1",
    key: "OPS",
    name: "Operations",
    status: "active",
    myRole: "manager",
  },
  {
    id: "00000000-0000-4000-8000-0000000000a2",
    key: "WEB",
    name: "Website",
    status: "active",
    myRole: "editor",
  },
] as unknown as Array<ProjectSummary>

/** Seeds every query the shell reads, so no test waits on the stand-in server. */
export const seedShell = (queryClient: QueryClient, inboxUnread = 0) => {
  queryClient.setQueryData(projectsQuery.queryKey, projects)
  queryClient.setQueryData(quickFindQuery("").queryKey, [] as Array<SearchHit>)
  queryClient.setQueryData(
    notificationsQuery(false).queryKey,
    Array.from(
      { length: inboxUnread },
      (_, index) =>
        ({ id: `n${index}`, readAt: null, archivedAt: null }) as unknown as Notification,
    ),
  )
  queryClient.setQueryData(channelsQuery.queryKey, [] as Array<ChannelSummary>)
}
