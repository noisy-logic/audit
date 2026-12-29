import type { ColumnId } from "@audit/domain/ids"
import type { TaskCard, TaskListResult } from "@audit/domain/tasks/schema"
import { waitingDeletes } from "@audit/web-core/board/delete-later"
import { listRows } from "@audit/web-core/tasks/mine"
import {
  type DefaultError,
  type InfiniteData,
  InfiniteQueryObserver,
  type InfiniteQueryObserverResult,
  keepPreviousData,
  type QueryKey,
} from "@tanstack/query-core"
import { useQueryClient } from "@tanstack/solid-query"
import { createComputed, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import type { BoardColumn } from "../board/board-data.ts"
import type { LaneData } from "../board/board-selection.ts"
import { fromStore } from "../lib/reactive.ts"

/** The one lane a list's rows make, for the board's selection, keys and panel. */
export const ROWS = "rows"

/** A paged list query of tasks (`projectTaskListQuery`, `myTasksListQuery`). */
type ListOptions = { readonly queryKey: QueryKey }

/** The group a row is under: rows show by `rank`, then in the list's order. */
export interface RowGroup {
  readonly key: string
  readonly label: string
  readonly rank: number
}

/** A sorted, paged list of tasks: its rows as the cache holds them, and the lane they make. */
export interface TaskRows extends LaneData {
  readonly rows: Accessor<ReadonlyArray<TaskCard>>
  /** Every task matching the filters, loaded or not, less those waiting for their delete. */
  readonly total: Accessor<number>
  /** Loaded tasks deleted with Undo still on offer: shown nowhere, counted nowhere. */
  readonly waitingCount: Accessor<number>
  /** The rows of the current filters and sort are in (not the last ones, kept meanwhile). */
  readonly ready: Accessor<boolean>
  readonly failed: Accessor<boolean>
  readonly refetch: () => void
  readonly hasMore: Accessor<boolean>
  readonly loadingMore: Accessor<boolean>
  /** Loads the next page, once at a time. */
  readonly loadMore: () => void
}

/**
 * Follows a paged list query with a signal: the rows are the cache's own objects, so a live
 * change of one row redraws that row (`useQuerySignal` does the same for single queries). The
 * last rows stay while another filter or sort loads.
 */
export const useTaskRows = (
  options: Accessor<ListOptions>,
  taskName: (task: TaskCard) => string,
  /** Groups the rows when set: each row once, the groups in their order. */
  groupOf?: Accessor<((task: TaskCard) => RowGroup) | undefined>,
): TaskRows => {
  const queryClient = useQueryClient()
  // The query-core types of the options and of their defaulted form do not meet: they are the
  // same object at run time.
  const defaulted = () =>
    queryClient.defaultQueryOptions({
      ...options(),
      placeholderData: keepPreviousData,
    } as never) as never
  const observer = new InfiniteQueryObserver<
    TaskListResult,
    DefaultError,
    InfiniteData<TaskListResult>,
    QueryKey,
    string | null
  >(queryClient, defaulted())
  const [result, setResult] = createSignal<
    InfiniteQueryObserverResult<InfiniteData<TaskListResult>>
  >(observer.getOptimisticResult(defaulted()))
  createComputed(
    on(
      options,
      () => {
        const next = defaulted()
        observer.setOptions(next)
        setResult(observer.getOptimisticResult(next))
      },
      { defer: true },
    ),
  )
  onCleanup(observer.subscribe((next) => setResult(next)))

  const data = createMemo(() => result().data)
  const waiting = fromStore(waitingDeletes)
  const loaded = createMemo(() => listRows(data()))
  const shownRows = createMemo(() => {
    const hidden = waiting()
    return hidden.size === 0 ? loaded() : loaded().filter((task) => !hidden.has(task.id))
  })
  const waitingCount = () => loaded().length - shownRows().length
  const rows = createMemo(() => {
    const shown = shownRows()
    const group = groupOf?.()
    if (group === undefined) return shown
    const ranks = new Map(shown.map((task) => [task.id, group(task).rank]))
    // Stable: within a group the rows keep the list's order.
    return shown.toSorted((a, b) => ranks.get(a.id)! - ranks.get(b.id)!)
  })
  const total = () => Math.max(0, (data()?.pages[0]?.total ?? 0) - waitingCount())
  const lanes = createMemo(() => ({ [ROWS]: rows().map((task): string => task.id) }))
  const tasks = createMemo(() => new Map(rows().map((task) => [task.id as string, task])))
  const column = createMemo((): BoardColumn => ({
    id: ROWS as ColumnId,
    name: "",
    category: "todo",
    position: "",
    wipLimit: null,
    overWipLimit: false,
    taskCount: total(),
    tasks: [],
    nextCursor: null,
  }))
  return {
    rows,
    total,
    waitingCount,
    ready: () => data() !== undefined && !result().isPlaceholderData,
    failed: () => result().isError && data() === undefined,
    refetch: () => void observer.refetch(),
    hasMore: () => result().hasNextPage,
    loadingMore: () => result().isFetchingNextPage,
    loadMore: () => {
      if (result().hasNextPage && !result().isFetchingNextPage) void observer.fetchNextPage()
    },
    tasks,
    lanes,
    columns: () => [column()],
    column: (id) => (id === ROWS ? column() : undefined),
    taskName: (id) => {
      const task = tasks().get(id)
      return task === undefined ? "" : taskName(task)
    },
  }
}
