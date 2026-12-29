import { infiniteQueryOptions, queryOptions } from "./query.ts"
import { Option, Schema } from "effect"
import { Me } from "@audit/domain/identity/schema"
import type { BoardId, ColumnId, ProjectId, TaskId, TeamId } from "@audit/domain/ids"
import {
  type BoardColumnPage,
  type BoardView,
  type ListTasksQuery,
  TASK_PAGE_DEFAULT,
  type TaskFilter,
} from "@audit/domain/tasks/schema"
import { callApi } from "./api.ts"
import { clearPendingSignOut, endSession, pendingSignOut } from "./sign-out.ts"
import { LAST_PERSON_KEY } from "./person-storage.ts"
import { appendColumnPage } from "./board/view.ts"
import { errorKind } from "./errors.ts"

const decodeMe = Schema.decodeUnknownOption(Me)

/**
 * How long a read a route's loader made counts as current. Realtime events invalidate what
 * changes, so this only keeps the page that mounts right after its loader from asking again.
 */
export const LOADED_STALE_TIME = 30_000

/**
 * Query keys. Realtime events invalidate these by prefix (see `realtime.ts`): every project-scoped
 * key starts with its feature name so a single prefix covers all of it.
 */
export const keys = {
  setup: ["setup"] as const,
  session: ["session"] as const,
  workspace: ["workspace"] as const,
  members: ["members"] as const,
  invites: ["invites"] as const,
  teams: ["teams"] as const,
  team: (teamId: string) => ["teams", teamId, "members"] as const,
  mine: ["mine"] as const,
  invitePreview: (token: string) => ["join", token] as const,
  projects: ["projects"] as const,
  adminProjects: ["admin", "projects"] as const,
  project: (projectId: ProjectId) => ["project", projectId] as const,
  access: (projectId: ProjectId) => ["access", projectId] as const,
  boards: (projectId: ProjectId) => ["boards", projectId] as const,
  board: (boardId: BoardId) => ["board", boardId] as const,
  boardView: (boardId: BoardId, query: ListTasksQuery) =>
    ["board", boardId, "view", query] as const,
  labels: (projectId: ProjectId) => ["labels", projectId] as const,
  tasks: (projectId: ProjectId, query: ListTasksQuery) => ["tasks", projectId, query] as const,
  task: (taskId: TaskId) => ["task", taskId] as const,
  savedFilters: (projectId: ProjectId) => ["saved-filters", projectId] as const,
  notifications: ["notifications"] as const,
  notificationList: (archived: boolean) => ["notifications", "list", archived] as const,
  notificationSettings: ["notifications", "settings"] as const,
  notificationUnreadCount: ["notifications", "unread-count"] as const,
  adminOverview: ["admin", "overview"] as const,
  adminEmail: ["admin", "email"] as const,
  adminStorage: ["admin", "storage"] as const,
  adminMaintenance: ["admin", "maintenance"] as const,
  adminAccessItem: (entityId: string) => ["admin", "access", "items", entityId] as const,
  adminAccessPerson: (userId: string) => ["admin", "access", "people", userId] as const,
}

/** The last signed-in person seen in this browser, so a reload while offline keeps the shell. */
const lastMe = (): Me | undefined => {
  try {
    const raw = localStorage.getItem(LAST_PERSON_KEY)
    return raw === null ? undefined : Option.getOrUndefined(decodeMe(JSON.parse(raw)))
  } catch {
    return undefined
  }
}

const rememberMe = (me: Me | null): void => {
  try {
    if (me === null) localStorage.removeItem(LAST_PERSON_KEY)
    else localStorage.setItem(LAST_PERSON_KEY, JSON.stringify(me))
  } catch {
    // Without storage an offline reload goes to the sign-in page, as before.
  }
}

/**
 * Whether this browser may hold a session: someone signed in here before, or a sign-out waits for
 * the server. Public pages ask `sessionQuery` only then, since asking with nobody signed in
 * answers 401, which the browser logs as an error.
 */
export const mayBeSignedIn = () => lastMe() !== undefined || pendingSignOut() !== null

/**
 * The signed-in user, or `null` when there is no session. Never throws on 401. When the server
 * cannot be reached, the person stays signed in as last seen (the frame says it is offline); only
 * the server saying "not signed in" signs them out. A sign-out made while offline (`endSession`)
 * ends the session the first time the server answers with it.
 */
export const sessionQuery = queryOptions({
  queryKey: keys.session,
  queryFn: () =>
    callApi((api) => api.me.get()).then(
      async (me) => {
        const leaving = pendingSignOut()
        if (leaving === me.userId) {
          await endSession(me.userId)
          return null
        }
        // Someone else signed in since.
        if (leaving !== null) clearPendingSignOut()
        rememberMe(me)
        return me
      },
      (error: unknown) => {
        const kind = errorKind(error)
        if (kind === "unauthorized") {
          clearPendingSignOut()
          rememberMe(null)
          return null
        }
        const known = kind === "network" ? lastMe() : undefined
        if (known !== undefined) return known
        throw error
      },
    ),
  retry: false,
  staleTime: 30_000,
})

export const setupStatusQuery = queryOptions({
  queryKey: keys.setup,
  queryFn: () => callApi((api) => api.setup.status()),
  retry: false,
})

export const workspaceQuery = queryOptions({
  queryKey: keys.workspace,
  queryFn: () => callApi((api) => api.workspace.get()),
})

export const membersQuery = queryOptions({
  queryKey: keys.members,
  queryFn: () => callApi((api) => api.members.list()),
  staleTime: LOADED_STALE_TIME,
})

/** Admin dashboard counts, storage and sign-up posture. Owners and admins only. */
export const adminOverviewQuery = queryOptions({
  queryKey: keys.adminOverview,
  queryFn: () => callApi((api) => api.admin.overview()),
})

export const adminEmailQuery = queryOptions({
  queryKey: keys.adminEmail,
  queryFn: () => callApi((api) => api.admin.emailStatus()),
})

export const adminStorageQuery = queryOptions({
  queryKey: keys.adminStorage,
  queryFn: () => callApi((api) => api.admin.storage()),
})

export const invitesQuery = queryOptions({
  queryKey: keys.invites,
  queryFn: () => callApi((api) => api.invites.list()),
})

export const teamsQuery = queryOptions({
  queryKey: keys.teams,
  queryFn: () => callApi((api) => api.teams.list()),
})

export const teamMembersQuery = (teamId: TeamId) =>
  queryOptions({
    queryKey: keys.team(teamId),
    queryFn: () => callApi((api) => api.teams.members({ params: { teamId } })),
  })

export const invitePreviewQuery = (token: string) =>
  queryOptions({
    queryKey: keys.invitePreview(token),
    queryFn: () => callApi((api) => api.join.preview({ params: { token } })),
    retry: false,
  })

// --- Projects ---------------------------------------------------------------

/** Projects visible to the caller, for the sidebar and project lookups. */
export const projectsQuery = queryOptions({
  queryKey: keys.projects,
  queryFn: () => callApi((api) => api.projects.list()),
  staleTime: 30_000,
})

/**
 * Where a project address leads: its project and canonical slug (`/api/projects/at/:address`), for
 * an address the person's project list does not hold: an old slug of a renamed project.
 */
export const projectAtQuery = (address: string) =>
  queryOptions({
    queryKey: [...keys.projects, "at", address] as const,
    queryFn: () => callApi((api) => api.projects.at({ params: { address } })),
    staleTime: 30_000,
    retry: false,
  })

/** Every project including archived and deleted ones; admins only. */
export const adminProjectsQuery = queryOptions({
  queryKey: keys.adminProjects,
  queryFn: () => callApi((api) => api.projects.adminList()),
})

export const projectQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: keys.project(projectId),
    queryFn: () => callApi((api) => api.projects.get({ params: { projectId } })),
  })

export const projectAccessQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: keys.access(projectId),
    queryFn: () => callApi((api) => api.projects.access({ params: { projectId } })),
  })

export const boardsQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: keys.boards(projectId),
    queryFn: () => callApi((api) => api.boards.list({ params: { projectId } })),
  })

export const labelsQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: keys.labels(projectId),
    queryFn: () => callApi((api) => api.boards.labels({ params: { projectId } })),
    staleTime: LOADED_STALE_TIME,
  })

export const savedFiltersQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: keys.savedFilters(projectId),
    queryFn: () => callApi((api) => api.tasks.savedFilters({ params: { projectId } })),
    staleTime: LOADED_STALE_TIME,
  })

// --- Tasks ------------------------------------------------------------------

/** The filters of a list or board query, without its sort and grouping. */
export const taskFilterOf = ({
  sort: _sort,
  sortDir: _sortDir,
  groupBy: _groupBy,
  ...filter
}: ListTasksQuery): TaskFilter => filter

/** The page of a board column that follows `cursor` (a column's `nextCursor`). */
export const fetchColumnPage = (
  boardId: BoardId,
  columnId: ColumnId,
  query: ListTasksQuery,
  cursor: string,
  limit?: number,
) =>
  callApi((api) =>
    api.tasks.boardColumn({
      params: { boardId, columnId },
      query: { ...taskFilterOf(query), cursor, ...(limit === undefined ? {} : { limit }) },
    }),
  )

/** The most cards one page may hold (`TaskPageLimit`). */
const PAGE_MAX = 200

/**
 * The board with the first page of each column. A refetch (a retry, a missed realtime event)
 * loads again as many cards as each column had loaded, so columns the user expanded stay expanded:
 * in pages as large as the server allows, the columns side by side.
 */
export const boardViewQuery = (boardId: BoardId, query: ListTasksQuery) =>
  queryOptions({
    queryKey: keys.boardView(boardId, query),
    queryFn: async ({ client, queryKey }): Promise<BoardView> => {
      const previous = client.getQueryData<BoardView>(queryKey)
      const loaded = new Map(previous?.columns.map((column) => [column.id, column.tasks.length]))
      const most = Math.max(0, ...loaded.values())
      const limit = most > TASK_PAGE_DEFAULT ? Math.min(most, PAGE_MAX) : undefined
      let view = await callApi((api) =>
        api.tasks.board({
          params: { boardId },
          query: limit === undefined ? query : { ...query, limit },
        }),
      )
      if (previous === undefined) return view
      const pages = await Promise.all(
        view.columns.map(async (first) => {
          const want = loaded.get(first.id) ?? 0
          const more: Array<BoardColumnPage> = []
          let count = first.tasks.length
          let cursor = first.nextCursor
          while (cursor !== null && count < want) {
            const page = await fetchColumnPage(boardId, first.id, query, cursor, PAGE_MAX)
            more.push(page)
            count += page.tasks.length
            cursor = page.nextCursor
          }
          return { id: first.id, more }
        }),
      )
      // Column by column, so a card that moved between columns is merged only once.
      for (const { id, more } of pages)
        for (const page of more) view = appendColumnPage(view, id, page)
      return view
    },
    staleTime: LOADED_STALE_TIME,
  })

/** The first page of a list query, for pickers that search tasks by text. */
export const taskListQuery = (projectId: ProjectId, query: ListTasksQuery) =>
  queryOptions({
    queryKey: keys.tasks(projectId, query),
    queryFn: () => callApi((api) => api.tasks.list({ params: { projectId }, query })),
  })

/** Every loaded page of a list query; `fetchNextPage` loads the next one. */
export const taskListPagesQuery = (projectId: ProjectId, query: ListTasksQuery) =>
  infiniteQueryOptions({
    queryKey: [...keys.tasks(projectId, query), "pages"] as const,
    queryFn: ({ pageParam }) =>
      callApi((api) =>
        api.tasks.list({
          params: { projectId },
          query: pageParam === null ? query : { ...query, cursor: pageParam },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })

export const myTasksQuery = queryOptions({
  queryKey: keys.mine,
  queryFn: () => callApi((api) => api.tasks.mine()),
})

export const taskDetailQuery = (taskId: TaskId) =>
  queryOptions({
    queryKey: keys.task(taskId),
    queryFn: () => callApi((api) => api.tasks.get({ params: { taskId } })),
    // A refused task is not asked for again by each part of the page that reads it.
    retryOnMount: false,
  })

/** Inbox entries: unarchived by default, or the archived list. Realtime invalidates the prefix. */
export const notificationsQuery = (archived: boolean) =>
  queryOptions({
    queryKey: keys.notificationList(archived),
    queryFn: () =>
      callApi((api) =>
        api.notifications.list({ query: { archived: archived ? "true" : "false" } }),
      ),
  })

/** The Inbox badge: a count, not the list. Realtime invalidates it with the notifications prefix. */
export const notificationUnreadCountQuery = queryOptions({
  queryKey: keys.notificationUnreadCount,
  queryFn: () => callApi((api) => api.notifications.unreadCount()),
  select: (data) => data.unread,
})

export const notificationSettingsQuery = queryOptions({
  queryKey: keys.notificationSettings,
  queryFn: () => callApi((api) => api.notifications.settings()),
})
