/**
 * What each screen reads before it first renders, for its route's loader. Every read starts at
 * once; a loader resolves when they are all in, so the page renders whole instead of piece by
 * piece. A failed read does not stop the page: the page's own query shows the error and retries.
 * The reads a first load needs are also in `preload.ts`, so the boot script can start them.
 */
import type { QueryClient } from "@tanstack/query-core"
import type { BoardPage, ListTasksQuery } from "@audit/domain/tasks/schema"
import { callApi } from "./api.ts"
import {
  boardViewQuery,
  keys,
  labelsQuery,
  membersQuery,
  projectsQuery,
  savedFiltersQuery,
  sessionQuery,
} from "./queries.ts"
import { quickFindQuery } from "./search.ts"
import { tagTreeQuery } from "./tags/queries.ts"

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

/** Puts each part of a board page where the board's own queries read it. */
const seedBoardPage = (queryClient: QueryClient, page: BoardPage, filters: ListTasksQuery) => {
  if (page.view !== null) {
    queryClient.setQueryData(keys.boardView(page.view.boardId, filters), page.view)
  }
  queryClient.setQueryData(keys.labels(page.projectId), page.labels)
  queryClient.setQueryData(keys.savedFilters(page.projectId), page.savedFilters)
}

/**
 * The board of the project with key `key`, with `filters`, and the project list it is found in.
 * The first time a project's board is read on this page (its labels are not in the cache), the
 * board, its labels and saved filters come in one answer by project key: on a first load the page
 * knows the key long before the ids. After that each is read by its id, as the page reads them.
 */
export const loadBoard = (
  queryClient: QueryClient,
  key: string,
  filters: ListTasksQuery,
): Promise<void> => {
  const project = queryClient
    .getQueryData(projectsQuery.queryKey)
    ?.find((candidate) => candidate.key === key && !candidate.metadataOnly)
  const boardId = project?.defaultBoardId ?? null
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
          callApi((api) => api.tasks.boardPage({ params: { key }, query: filters })).then((page) =>
            seedBoardPage(queryClient, page, filters),
          ),
        ]
  return settled([
    ...own,
    // The project scope the board renders in.
    queryClient.ensureQueryData({ ...projectsQuery, retry: false }),
    queryClient.ensureQueryData({ ...membersQuery, retry: false }),
    queryClient.ensureQueryData({ ...tagTreeQuery, retry: false }),
  ])
}
