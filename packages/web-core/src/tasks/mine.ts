/**
 * My tasks and the project task list in the browser: the address of My tasks, the layout each
 * person last chose, the queries, and how one changed task is patched into what is cached. The
 * server filters, sorts, pages and counts; a change made elsewhere asks it for that one task
 * under each cached set of filters, never for a whole list again.
 */
import type { BoardId, ProjectId, TaskId, UserId } from "@audit/domain/ids"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import {
  type BoardColumnPage,
  type CategoryCounts,
  type ListTasksQuery,
  type MyTasksFilter,
  type MyTasksQuery,
  type MyTasksView,
  type MyTaskState,
  type TaskCard,
  type TaskListResult,
  TaskSortField,
} from "@audit/domain/tasks/schema"
import type { InfiniteData, QueryClient } from "@tanstack/query-core"
import { Option, Schema } from "effect"
import { callApi } from "../api.ts"
import { validateBoardSearch } from "../board/model.ts"
import { personKey } from "../person-storage.ts"
import { LOADED_STALE_TIME, taskFilterOf } from "../queries.ts"
import { infiniteQueryOptions, queryOptions } from "../query.ts"
import { parseCommentId } from "./search.ts"

// --- The address ----------------------------------------------------------------

export type MyTasksLayout = "board" | "list"
export type SortDir = "asc" | "desc"

/** Who My tasks shows: nobody named is the person themself; `anyone` drops the filter. */
export const ANYONE = "anyone"

/**
 * My tasks' address: the list's filters; `assigneeId` a person or `anyone` (left out: me);
 * `projectId`; `layout`; the list's `sort` and `sortDir`; `task`, the id of the task open in the
 * side panel, and `comment`, one of its comments; `new=task`, a request to open "New task".
 */
export type MyTasksSearch = Omit<ListTasksQuery, "assigneeId" | "groupBy"> & {
  readonly assigneeId?: UserId | typeof ANYONE
  readonly projectId?: ProjectId
  readonly layout?: MyTasksLayout
  readonly task?: string
  readonly comment?: string
  readonly new?: "task"
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const decodeSort = Schema.decodeUnknownOption(TaskSortField)

/** My tasks' search params, each on its own: a value that does not fit is dropped. */
export const validateMyTasksSearch = (search: Record<string, unknown>): MyTasksSearch => {
  const { groupBy: _groupBy, assigneeId, sort, ...filters } = validateBoardSearch(search)
  const raw = search["assigneeId"]
  const task = search["task"]
  const projectId = search["projectId"]
  const layout = search["layout"]
  const comment = parseCommentId(search["comment"])
  const sorted = decodeSort(sort)
  const openTask = typeof task === "string" && UUID.test(task) ? task : undefined
  return {
    ...filters,
    ...(raw === ANYONE ? { assigneeId: ANYONE } : assigneeId === undefined ? {} : { assigneeId }),
    ...(typeof projectId === "string" && UUID.test(projectId)
      ? { projectId: projectId as ProjectId }
      : {}),
    ...(layout === "board" || layout === "list" ? { layout } : {}),
    ...(Option.isSome(sorted) && sorted.value !== "position" ? { sort: sorted.value } : {}),
    ...(openTask === undefined ? {} : { task: openTask }),
    ...(openTask === undefined || comment === undefined ? {} : { comment }),
    ...(search["new"] === "task" ? { new: "task" as const } : {}),
  }
}

/**
 * What My tasks asks the server for under this address, for the person `me`: the same object
 * for the same filters, so it can key a query.
 */
export const myTasksFilterOf = (search: MyTasksSearch, me: UserId | undefined): MyTasksFilter => {
  const {
    assigneeId,
    projectId,
    layout: _layout,
    task: _task,
    comment: _comment,
    new: _new,
    sort: _sort,
    sortDir: _sortDir,
    ...filters
  } = search
  const assignee = assigneeId === ANYONE ? undefined : (assigneeId ?? me)
  return {
    ...taskFilterOf(filters),
    ...(assignee === undefined ? {} : { assigneeId: assignee }),
    ...(projectId === undefined ? {} : { projectId }),
  }
}

/** The layout this person last chose, on this device. */
export const readMyTasksLayout = (): MyTasksLayout => {
  try {
    return localStorage.getItem(personKey("audit.myTasks.layout")) === "list" ? "list" : "board"
  } catch {
    return "board"
  }
}

export const writeMyTasksLayout = (layout: MyTasksLayout): void => {
  try {
    localStorage.setItem(personKey("audit.myTasks.layout"), layout)
  } catch {
    // Storage refused (private mode): the address still holds the choice.
  }
}

// --- Queries --------------------------------------------------------------------

export const mineKeys = {
  view: (filter: MyTasksQuery) => ["mine", "view", filter] as const,
  list: (filter: MyTasksFilter, sort: ListSort) => ["mine", "list", filter, sort] as const,
  projectList: (projectId: ProjectId, query: ListTasksQuery, sort: ListSort) =>
    ["task-list", projectId, query, sort] as const,
}

/** A list's order: a field and its direction. */
export interface ListSort {
  readonly sort: typeof TaskSortField.Type
  readonly dir: SortDir
}
/** My tasks list's order unless the address names one: due date, then priority. */
export const myListOrder = (search: MyTasksSearch): ListSort => ({
  sort: search.sort ?? "due",
  dir: search.sortDir ?? "asc",
})

/** Rows per page of a list; enough to fill a tall window twice. */
export const LIST_PAGE = 100

export const myTasksViewQuery = (filter: MyTasksQuery) =>
  queryOptions({
    queryKey: mineKeys.view(filter),
    queryFn: () => callApi((api) => api.tasks.mine({ query: filter })),
    staleTime: LOADED_STALE_TIME,
  })

export const fetchMyCategoryPage = (
  filter: MyTasksFilter,
  category: ColumnCategory,
  cursor: string,
): Promise<BoardColumnPage> =>
  callApi((api) => api.tasks.mineCategory({ params: { category }, query: { ...filter, cursor } }))

export const myTasksListQuery = (filter: MyTasksFilter, order: ListSort) =>
  infiniteQueryOptions({
    queryKey: mineKeys.list(filter, order),
    queryFn: ({ pageParam }) =>
      callApi((api) =>
        api.tasks.mineList({
          query: {
            ...filter,
            sort: order.sort,
            sortDir: order.dir,
            limit: LIST_PAGE,
            ...(pageParam === null ? {} : { cursor: pageParam }),
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: LOADED_STALE_TIME,
  })

export const projectTaskListQuery = (
  projectId: ProjectId,
  query: ListTasksQuery,
  order: ListSort,
) =>
  infiniteQueryOptions({
    queryKey: mineKeys.projectList(projectId, query, order),
    queryFn: ({ pageParam }) =>
      callApi((api) =>
        api.tasks.list({
          params: { projectId },
          query: {
            ...query,
            sort: order.sort,
            sortDir: order.dir,
            limit: LIST_PAGE,
            ...(pageParam === null ? {} : { cursor: pageParam }),
          },
        }),
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: LOADED_STALE_TIME,
  })

// --- Order ------------------------------------------------------------------------

const PRIORITY_RANK = { none: 0, low: 1, medium: 2, high: 3, urgent: 4 } as const

const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The server's tie-breakers after the sort value: position, then id, byte by byte. */
const ties = (a: TaskCard, b: TaskCard) => text(a.position, b.position) || text(a.id, b.id)

/** A missing due date after every date ascending, before them descending, as Postgres sorts. */
const dueTime = (task: TaskCard) => task.dueAt?.getTime() ?? Number.POSITIVE_INFINITY

/**
 * Two cards in the server's order for `order`. `columnRank` places a card's column for the
 * board's order (`position`); a column it does not know comes last.
 */
export const compareCards = (
  order: ListSort,
  columnRank: ReadonlyMap<string, number> = new Map(),
) => {
  const sign = order.dir === "asc" ? 1 : -1
  const rank = (task: TaskCard) => columnRank.get(task.columnId) ?? Number.POSITIVE_INFINITY
  const value = (a: TaskCard, b: TaskCard): number => {
    switch (order.sort) {
      case "position":
        return rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1
      case "priority":
        return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
      case "number":
        return a.number - b.number
      case "updatedAt":
        return a.updatedAt.getTime() - b.updatedAt.getTime()
      case "dueAt":
        return dueTime(a) === dueTime(b) ? 0 : dueTime(a) < dueTime(b) ? -1 : 1
      case "due":
        return (
          (dueTime(a) === dueTime(b) ? 0 : dueTime(a) < dueTime(b) ? -1 : 1) ||
          PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]
        )
      default:
        return 0
    }
  }
  return (a: TaskCard, b: TaskCard) => sign * value(a, b) || ties(a, b)
}

/** My tasks' order within a category. */
const byDue = compareCards({ sort: "due", dir: "asc" })

// --- Patching -----------------------------------------------------------------------

/**
 * Appends a further page to one category of My tasks. A card already shown anywhere (a live
 * change placed it) is not added again.
 */
export const appendCategoryPage = (
  view: MyTasksView,
  category: ColumnCategory,
  page: BoardColumnPage,
): MyTasksView => {
  const shown = new Set(view.categories.flatMap((entry) => entry.tasks.map((task) => task.id)))
  return {
    ...view,
    categories: view.categories.map((entry) =>
      entry.category !== category
        ? entry
        : {
            ...entry,
            tasks: [...entry.tasks, ...page.tasks.filter((task) => !shown.has(task.id))],
            nextCursor: page.nextCursor,
          },
    ),
  }
}

/** The card held for `taskId` in My tasks, if loaded. */
const heldIn = (view: MyTasksView, taskId: string) => {
  for (const entry of view.categories) {
    const held = entry.tasks.find((task) => task.id === taskId)
    if (held !== undefined) return held
  }
  return undefined
}

/**
 * Puts one task into My tasks as the server now shows it: it leaves the category it was in, and
 * joins its category where it falls among the loaded cards (past them, the next page brings it);
 * every category takes the server's count. Untouched categories keep their object. An answer
 * older than the card held changes nothing.
 */
export const applyMyTaskState = (
  view: MyTasksView,
  taskId: string,
  card: TaskCard | null,
  counts: CategoryCounts,
): MyTasksView => {
  const held = heldIn(view, taskId)
  if (held !== undefined && card !== null && held.version > card.version) return view
  const totals = new Map<string, number>(counts.map((row) => [row.category, row.taskCount]))
  let changed = false
  const categories = view.categories.map((entry) => {
    const at = entry.tasks.findIndex((task) => task.id === taskId)
    const edge = entry.tasks.at(-1)
    const joining =
      card !== null &&
      card.columnCategory === entry.category &&
      (entry.nextCursor === null || (edge !== undefined && byDue(card, edge) <= 0))
        ? card
        : null
    const taskCount = totals.get(entry.category) ?? 0
    if (at < 0 && joining === null && taskCount === entry.taskCount) return entry
    changed = true
    const others = at < 0 ? entry.tasks : entry.tasks.toSpliced(at, 1)
    const tasks = joining === null ? others : [...others, joining].toSorted(byDue)
    return { ...entry, tasks, taskCount }
  })
  return changed ? { ...view, categories } : view
}

/** Every row loaded in a list's pages, in order. */
export const listRows = (data: InfiniteData<TaskListResult> | undefined): TaskCard[] =>
  data === undefined
    ? []
    : data.pages.flatMap((page) => page.groups.flatMap((group) => group.tasks))

/**
 * Puts one task into a cached list as the server now shows it: out of the page it was in, and
 * into the page where it now sorts when that is among the loaded rows; every page takes the new
 * total. Pages it does not touch keep their object.
 */
export const applyListRow = (
  data: InfiniteData<TaskListResult>,
  taskId: string,
  card: TaskCard | null,
  total: number,
  order: ListSort,
): InfiniteData<TaskListResult> => {
  const loaded = listRows(data)
  // The columns in the order the loaded rows come in: the server's, for the board's order.
  const columnRank = new Map<string, number>()
  for (const task of loaded) {
    if (task.id !== taskId && !columnRank.has(task.columnId))
      columnRank.set(task.columnId, columnRank.size)
  }
  const compare = compareCards(order, columnRank)
  const held = loaded.find((task) => task.id === taskId)
  if (held !== undefined && card !== null && held.version > card.version) return data
  const last = data.pages.length - 1
  // The page the card joins: the first whose last row sorts after it, else the last page when
  // nothing more is to load.
  const home =
    card === null
      ? -1
      : data.pages.findIndex((page, index) => {
          const end = page.groups.flatMap((group) => group.tasks).at(-1)
          return (
            (end !== undefined && compare(card, end) <= 0) ||
            (index === last && page.nextCursor === null)
          )
        })
  const pages = data.pages.map((page, index) => {
    const rows = page.groups.flatMap((group) => group.tasks)
    const at = rows.findIndex((task) => task.id === taskId)
    if (at < 0 && index !== home && page.total === total) return page
    const others = at < 0 ? rows : rows.toSpliced(at, 1)
    const tasks = index === home && card !== null ? [...others, card].toSorted(compare) : others
    return { ...page, total, groups: [{ key: "all", label: "", tasks }] }
  })
  return { ...data, pages }
}

// --- Live changes ---------------------------------------------------------------------

/** The filters a cached My tasks view or list was asked with. */
const filterOfKey = (key: ReadonlyArray<unknown>) => key[2] as MyTasksFilter

const orderOfKey = (key: ReadonlyArray<unknown>, at: number) => key[at] as ListSort

/**
 * Brings one task up to date wherever My tasks is cached, one request per set of filters. A view
 * whose request fails loads again whole, so it heals.
 */
export const syncMyTask = async (
  queryClient: QueryClient,
  taskId: TaskId,
  version?: number,
): Promise<void> => {
  const views = queryClient.getQueriesData<MyTasksView>({ queryKey: ["mine", "view"] })
  const lists = queryClient.getQueriesData<InfiniteData<TaskListResult>>({
    queryKey: ["mine", "list"],
  })
  const current = (held: TaskCard | undefined) =>
    version !== undefined && held !== undefined && held.version >= version
  const asked = new Map<string, Promise<MyTaskState>>()
  const stateFor = (filter: MyTasksFilter) => {
    const id = JSON.stringify(filter)
    const known = asked.get(id)
    if (known !== undefined) return known
    const state = callApi((api) => api.tasks.mineCard({ params: { taskId }, query: filter }))
    asked.set(id, state)
    return state
  }
  await Promise.all([
    ...views.map(async ([key, view]) => {
      if (view === undefined || current(heldIn(view, taskId))) return
      try {
        const state = await stateFor(filterOfKey(key))
        queryClient.setQueryData<MyTasksView>(key, (now) =>
          now === undefined ? now : applyMyTaskState(now, taskId, state.card, state.counts),
        )
      } catch {
        await queryClient.invalidateQueries({ queryKey: key, exact: true })
      }
    }),
    ...lists.map(async ([key, data]) => {
      if (data === undefined || current(listRows(data).find((task) => task.id === taskId))) return
      try {
        const state = await stateFor(filterOfKey(key))
        const total = state.counts.reduce((sum, row) => sum + row.taskCount, 0)
        queryClient.setQueryData<InfiniteData<TaskListResult>>(key, (now) =>
          now === undefined
            ? now
            : applyListRow(now, taskId, state.card, total, orderOfKey(key, 3)),
        )
      } catch {
        await queryClient.invalidateQueries({ queryKey: key, exact: true })
      }
    }),
  ])
}

/**
 * Brings one task up to date in every cached task list of its project: the board's one-card
 * answer under each list's filters gives the row and the counts.
 */
export const syncProjectListRow = async (
  queryClient: QueryClient,
  projectId: ProjectId,
  boardId: BoardId,
  taskId: TaskId,
  version?: number,
): Promise<void> => {
  const lists = queryClient.getQueriesData<InfiniteData<TaskListResult>>({
    queryKey: ["task-list", projectId],
  })
  await Promise.all(
    lists.map(async ([key, data]) => {
      if (data === undefined) return
      const held = listRows(data).find((task) => task.id === taskId)
      if (version !== undefined && held !== undefined && held.version >= version) return
      try {
        const state = await callApi((api) =>
          api.tasks.boardCard({
            params: { boardId, taskId },
            query: taskFilterOf(key[2] as ListTasksQuery),
          }),
        )
        const total = state.counts.reduce((sum, row) => sum + row.taskCount, 0)
        queryClient.setQueryData<InfiniteData<TaskListResult>>(key, (now) =>
          now === undefined
            ? now
            : applyListRow(now, taskId, state.card, total, orderOfKey(key, 3)),
        )
      } catch {
        await queryClient.invalidateQueries({ queryKey: key, exact: true })
      }
    }),
  )
}
