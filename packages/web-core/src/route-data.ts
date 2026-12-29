/**
 * What each screen reads before it first renders, for its route's loader. Every read starts at
 * once; a loader resolves when they are all in, so the page renders whole instead of piece by
 * piece. A failed read does not stop the page: the page's own query shows the error and retries.
 * The reads a first load needs are also in `preload.ts`, so the boot script can start them.
 */
import type { QueryClient } from "@tanstack/query-core"
import type { SearchQuery } from "@audit/domain/search/schema"
import type { BoardPage, ListTasksQuery } from "@audit/domain/tasks/schema"
import { readSlug } from "@audit/domain/projects/refs"
import type { BoardId, ChannelId, MessageId } from "@audit/domain/ids"
import { callApi } from "./api.ts"
import { chatLandingChannelId, readLastChannel } from "./chat/model.ts"
import { channelQuery, channelsQuery } from "./chat/queries.ts"
import { channelHref } from "./entity-links.ts"
import { homeTasksQuery } from "./home.ts"
import {
  boardViewQuery,
  keys,
  labelsQuery,
  membersQuery,
  notificationsQuery,
  projectsQuery,
  savedFiltersQuery,
  sessionQuery,
} from "./queries.ts"
import type { DocId, ProjectId } from "@audit/domain/ids"
import { docQuery, docTextQuery, docTreeQuery } from "./docs/queries.ts"
import { quickFindQuery } from "./search.ts"
import { componentSearchQuery, searchPagesQuery } from "./search-page.ts"
import {
  LIST_PAGE,
  type ListSort,
  type MyTasksSearch,
  myTasksFilterOf,
  myTasksListQuery,
  myTasksViewQuery,
  projectTaskListQuery,
  readMyTasksLayout,
} from "./tasks/mine.ts"

/** Settles when every read has, whatever each answered. */
const settled = (reads: ReadonlyArray<Promise<unknown>>): Promise<void> =>
  Promise.allSettled(reads).then(() => undefined)

/**
 * The shell's reads: the session, and the sidebar's lists alongside it. The lists are tried once;
 * the sidebar asks again if they fail.
 */
export const loadShell = (queryClient: QueryClient) => ({
  session: queryClient.fetchQuery(sessionQuery).catch(() => null),
  sidebar: settled([
    queryClient.ensureQueryData({ ...quickFindQuery(""), retry: false }),
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
  ]),
})

/** The project list. */
export const loadProjectsPage = (queryClient: QueryClient): Promise<void> =>
  settled([
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
  ])

/**
 * Home: the person's open tasks, their inbox, their projects and the people the rows name. The
 * recently opened items are the sidebar's, read by the shell already.
 */
export const loadHome = async (queryClient: QueryClient): Promise<void> => {
  const reads = [
    queryClient.ensureQueryData({ ...notificationsQuery(false), retry: false }),
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
  ]
  const me = (await queryClient.ensureQueryData(sessionQuery).catch(() => null))?.userId
  return settled([
    ...reads,
    ...(me === undefined
      ? []
      : [queryClient.ensureInfiniteQueryData({ ...homeTasksQuery(me), retry: false })]),
  ])
}

/** The inbox, or its archive, with the people and projects its rows name. */
export const loadInbox = (queryClient: QueryClient, archived: boolean): Promise<void> =>
  settled([
    queryClient.ensureQueryData({ ...notificationsQuery(archived), retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
  ])

/**
 * Search: the first page of hits for `query` and the components' results for its words, when it
 * asks anything, with the projects and people its filters offer.
 */
export const loadSearch = (queryClient: QueryClient, query: SearchQuery | null): Promise<void> =>
  settled([
    ...(query === null
      ? []
      : [queryClient.ensureInfiniteQueryData({ ...searchPagesQuery(query), retry: false })]),
    ...(query?.q === undefined
      ? []
      : [queryClient.ensureQueryData({ ...componentSearchQuery(query.q), retry: false })]),
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
  ])

/** Puts each part of a board page where the board's own queries read it. */
const seedBoardPage = (queryClient: QueryClient, page: BoardPage, filters: ListTasksQuery) => {
  if (page.view !== null) {
    queryClient.setQueryData(keys.boardView(page.view.boardId, filters), page.view)
  }
  queryClient.setQueryData(keys.labels(page.projectId), page.labels)
  queryClient.setQueryData(keys.savedFilters(page.projectId), page.savedFilters)
}

/**
 * The board of the project at `address` (its slug as typed, or an old one), with `filters`, and the
 * project list it is found in. The first time a project's board is read on this page (its labels are
 * not in the cache), the board, its labels and saved filters come in one answer by address, with
 * the canonical slug: on a first load the page knows the address long before the ids. After that
 * each is read by its id, as the page reads them. `board` names another of the project's boards
 * than the one it opens with; that one's view is read by its id alongside.
 */
export const loadBoard = (
  queryClient: QueryClient,
  address: string,
  filters: ListTasksQuery,
  board?: string,
): Promise<void> => {
  const project = queryClient
    .getQueryData(projectsQuery.queryKey)
    ?.find((candidate) => candidate.slug === readSlug(address))
  const boardId = (board as BoardId | undefined) ?? project?.defaultBoardId ?? null
  const own =
    project !== undefined &&
    boardId !== null &&
    queryClient.getQueryState(keys.labels(project.id)) !== undefined
      ? [
          queryClient.ensureQueryData({ ...boardViewQuery(boardId, filters), retry: false }),
          queryClient.ensureQueryData({ ...labelsQuery(project.id), retry: false }),
          queryClient.ensureQueryData({ ...savedFiltersQuery(project.id), retry: false }),
        ]
      : [
          callApi((api) => api.tasks.boardPage({ params: { address }, query: filters })).then(
            (page) => seedBoardPage(queryClient, page, filters),
          ),
          ...(board === undefined
            ? []
            : [
                queryClient.ensureQueryData({
                  ...boardViewQuery(board as BoardId, filters),
                  retry: false,
                }),
              ]),
        ]
  return settled([
    ...own,
    // The project scope the board renders in.
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
  ])
}

/**
 * My tasks for the person signed in, in the layout the address names (else the one they last
 * chose), with the people and projects its filters offer. Tags wait for the filter menu.
 */
export const loadMyTasks = async (
  queryClient: QueryClient,
  search: MyTasksSearch,
  order: ListSort,
): Promise<void> => {
  const me = (await queryClient.ensureQueryData(sessionQuery).catch(() => null))?.userId
  const filter = myTasksFilterOf(search, me)
  const layout = search.layout ?? readMyTasksLayout()
  return settled([
    layout === "board"
      ? queryClient.ensureQueryData({ ...myTasksViewQuery(filter), retry: false })
      : queryClient.ensureInfiniteQueryData({ ...myTasksListQuery(filter, order), retry: false }),
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
  ])
}

/**
 * The task list of the project at `address`, with what its filters and saved views offer. As for
 * the board, the first time a project's list is read on this page its first page, labels and saved
 * filters come in one answer by address, which the boot script can ask for before the app runs;
 * after that each is read by its id.
 */
export const loadTaskList = (
  queryClient: QueryClient,
  address: string,
  filters: ListTasksQuery,
  order: ListSort,
): Promise<void> => {
  const project = queryClient
    .getQueryData(projectsQuery.queryKey)
    ?.find((candidate) => candidate.slug === readSlug(address))
  const own =
    project !== undefined && queryClient.getQueryState(keys.labels(project.id)) !== undefined
      ? [
          queryClient.ensureInfiniteQueryData({
            ...projectTaskListQuery(project.id, filters, order),
            retry: false,
          }),
          queryClient.ensureQueryData({ ...labelsQuery(project.id), retry: false }),
          queryClient.ensureQueryData({ ...savedFiltersQuery(project.id), retry: false }),
        ]
      : [
          callApi((api) =>
            api.tasks.listPage({
              params: { address },
              query: { ...filters, sort: order.sort, sortDir: order.dir, limit: LIST_PAGE },
            }),
          ).then((page) => {
            queryClient.setQueryData(
              projectTaskListQuery(page.projectId, filters, order).queryKey,
              { pages: [page.page], pageParams: [null] },
            )
            queryClient.setQueryData(keys.labels(page.projectId), page.labels)
            queryClient.setQueryData(keys.savedFilters(page.projectId), page.savedFilters)
          }),
        ]
  return settled([
    ...own,
    // The project scope the list renders in.
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
  ])
}

/**
 * A docs page: its explorer's tree starts loading. The loader does not wait for it, so a doc's
 * text never waits for the explorer.
 */
export const loadDocsTree = (queryClient: QueryClient, projectId: ProjectId | null): void => {
  void queryClient.prefetchQuery(docTreeQuery(projectId))
}

/** A project's explorer tree, by the project's address (its id comes with the projects). */
export const loadProjectDocsTree = (queryClient: QueryClient, slug: string): void => {
  void queryClient.ensureQueryData({ ...projectsQuery, retry: false }).then(
    (projects) => {
      const project = projects.find((candidate) => candidate.slug === slug)
      if (project !== undefined) loadDocsTree(queryClient, project.id)
    },
    () => undefined,
  )
}

/**
 * A doc page: the doc (its title, role and folders), its saved text and, in the space, the
 * explorer's tree start at once. Nothing waits: the live text arrives over the doc's own
 * connection, and the page draws the saved one until then.
 */
export const loadDoc = (
  queryClient: QueryClient,
  docId: DocId,
  projectSlug: string | null,
): void => {
  void queryClient.prefetchQuery(docQuery(docId))
  void queryClient.prefetchQuery(docTextQuery(docId))
  if (projectSlug === null) loadDocsTree(queryClient, null)
  else loadProjectDocsTree(queryClient, projectSlug)
}

/** Chat's list of conversations, beside every chat page. */
export const loadChat = (queryClient: QueryClient): Promise<void> =>
  settled([queryClient.ensureQueryData({ ...channelsQuery, retry: false })])

/**
 * Where `/chat` lands on a wide screen: the last conversation, else the first one listed;
 * `undefined` without any, or when the list cannot be read (the page says so).
 */
export const chatLandingHref = async (queryClient: QueryClient): Promise<string | undefined> => {
  const channels = await queryClient
    .ensureQueryData({ ...channelsQuery, retry: false })
    .catch(() => undefined)
  if (channels === undefined) return undefined
  const id = chatLandingChannelId(
    channels.filter((channel) => channel.archivedAt === null),
    readLastChannel(),
  )
  return id === undefined ? undefined : channelHref(id)
}

/**
 * A conversation: its header, the list beside it, and the newest page of its messages (or the run
 * around the message a link points at). The messages are not a query: the run is the channel
 * window, which realtime patches. Its code comes with the first conversation, not with the shell; the
 * first load asks for the messages before it is there (`ROUTE_REQUESTS`).
 */
export const loadChannel = (
  queryClient: QueryClient,
  channelId: ChannelId,
  messageId: MessageId | undefined,
): Promise<void> =>
  settled([
    queryClient.ensureQueryData({ ...channelsQuery, retry: false }),
    queryClient.ensureQueryData(channelQuery(channelId)),
    import("./chat/window.ts").then(({ channelWindow }) =>
      channelWindow(channelId).open(messageId),
    ),
  ])
