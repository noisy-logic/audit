import type { BoardId, ColumnId, TaskId, UserId } from "@audit/domain/ids"
import type { Me, Member } from "@audit/domain/identity/schema"
import type { Label, ProjectSummary } from "@audit/domain/projects/schema"
import type { BoardView, ListTasksQuery, SavedFilter, TaskCard } from "@audit/domain/tasks/schema"
import { waitingDeletes, withoutTasks } from "@audit/web-core/board/delete-later"
import { laneOf, type MoveRequest } from "@audit/web-core/board/model"
import { shortTaskRef } from "@audit/domain/projects/refs"
import {
  type BulkAction,
  type NewTaskInput,
  bulkActionMutation,
  createTaskMutation,
  loadMoreColumnMutation,
  moveManyMutation,
  moveTaskMutation,
} from "@audit/web-core/board/mutations"
import {
  boardViewQuery,
  labelsQuery,
  membersQuery,
  savedFiltersQuery,
  sessionQuery,
} from "@audit/web-core/queries"
import { countActiveFilters } from "@audit/web-core/tasks/search"
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/solid-query"
import { createMemo, createSignal, type Accessor } from "solid-js"
import { useQuerySignal, type QuerySignal } from "../lib/query-signal.ts"
import { fromStore } from "../lib/reactive.ts"
import { filtersOf, type BoardSearch } from "./board-search.ts"
import { boardColumnsQuery } from "./columns-query.ts"
import { useFilterTags, type FilterTags } from "./task-filters.ts"

/** The board a screen shows: its project, its id, and the address with its filters. */
export interface BoardScope {
  readonly project: ProjectSummary
  readonly boardId: BoardId
  readonly search: Accessor<BoardSearch>
}

export type BoardColumn = BoardView["columns"][number]
/** The cards' ids by column, in order. */
export type Lanes = Readonly<Record<string, ReadonlyArray<string>>>

export interface BoardData {
  readonly me: Accessor<UserId | undefined>
  readonly session: UseQueryResult<Me | null>
  /** The address's filters, the same object while they do not change. */
  readonly filters: Accessor<ListTasksQuery>
  readonly filtered: Accessor<boolean>
  readonly view: QuerySignal<BoardView>
  readonly members: UseQueryResult<ReadonlyArray<Member>>
  readonly labels: UseQueryResult<ReadonlyArray<Label>>
  readonly savedViews: UseQueryResult<ReadonlyArray<SavedFilter>>
  readonly tags: FilterTags
  readonly columns: Accessor<ReadonlyArray<BoardColumn>>
  readonly column: (id: string | undefined) => BoardColumn | undefined
  readonly lanes: Accessor<Lanes>
  readonly tasks: Accessor<ReadonlyMap<string, TaskCard>>
  /** A card's name on its board (`#34`), `""` when it is not on the board. */
  readonly taskName: (id: string) => string
  /** Cards matching the filters, loaded or not. */
  readonly shown: Accessor<number>
  /** Cards on the board without filters. */
  readonly all: Accessor<number>
  readonly memberNames: Accessor<ReadonlyMap<string, string>>
  readonly labelNames: Accessor<ReadonlyMap<string, string>>
  readonly move: (request: MoveRequest) => Promise<unknown>
  readonly moveMany: (input: {
    taskIds: ReadonlyArray<TaskId>
    columnId: ColumnId
  }) => Promise<unknown>
  readonly create: (input: NewTaskInput) => Promise<TaskCard>
  readonly bulk: (action: BulkAction) => Promise<unknown>
  /** Columns loading their next page. */
  readonly loading: Accessor<ReadonlySet<string>>
  /** Loads a column's next page; resolves once it is in, or once it failed (the toast says so). */
  readonly loadNext: (columnId: string) => Promise<void>
}

/**
 * What the board shows and writes: its view under the address's filters, the project's members,
 * labels, saved views and tags, the cards by id and by column, and the writes on them. Every
 * other part of the board reads the cards from here.
 */
export const useBoardData = (props: BoardScope): BoardData => {
  const queryClient = useQueryClient()
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const filters = createMemo(() => filtersOf(props.search()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  })
  const filtered = () => countActiveFilters(filters()) > 0
  // The cache's own object, never copied: a change of one card costs the columns it touched.
  const view = useQuerySignal(() => ({
    ...boardViewQuery(props.boardId, filters()),
    // A change of filters keeps the board on screen until the matching cards are in. Not a closure
    // made here: the query keeps its last options, and that would keep this board with them.
    placeholderData: keepPreviousData,
    // The board's writes keep each column they leave alone; comparing thousands of cards on
    // every write would cost more than the redraw it saves.
    structuralSharing: false,
  }))
  // The board's size without filters, for "Showing N of M": one card per column is enough.
  const total = useQuery(() => ({ ...boardColumnsQuery(props.boardId), enabled: filtered() }))
  const members = useQuery(() => membersQuery)
  const labels = useQuery(() => labelsQuery(props.project.id))
  const savedViews = useQuery(() => savedFiltersQuery(props.project.id))
  const tags = useFilterTags(() => filters().tag !== undefined)

  // Cards whose delete waits on Undo are left out of every view, also one loaded meanwhile.
  const waiting = fromStore(waitingDeletes)
  const shownView = createMemo(() =>
    view.data === undefined ? undefined : withoutTasks(view.data, waiting()),
  )
  const columns = () => shownView()?.columns ?? []
  const column = (id: string | undefined): BoardColumn | undefined =>
    columns().find((candidate) => candidate.id === id)
  // A column whose cards did not change keeps its array, so only the columns a change touched
  // lay their rows out again; a column whose cards array is the same is not even looked at. When
  // no column's order changed, the lanes stay the same object and nothing that reads them runs.
  const lanes = createMemo<Lanes>((previous) => {
    let same = Object.keys(previous).length === columns().length
    const next: Record<string, ReadonlyArray<string>> = {}
    for (const entry of columns()) {
      const ids = laneOf(entry.tasks)
      const before = previous[entry.id]
      const kept =
        before !== undefined &&
        (before === ids ||
          (before.length === ids.length && before.every((card, at) => card === ids[at])))
          ? before
          : ids
      if (kept !== before) same = false
      next[entry.id] = kept
    }
    return same ? previous : next
  }, {})
  // Cards by id, kept up to date column by column: a column whose cards array did not change is
  // not walked again. The map is the same object throughout, so it says when it changed itself.
  const byId = new Map<string, TaskCard>()
  let indexed = new Map<string, ReadonlyArray<TaskCard>>()
  let changedCards = false
  const tasks = createMemo<ReadonlyMap<string, TaskCard>>(
    () => {
      const now = new Map(columns().map((entry) => [entry.id as string, entry.tasks]))
      changedCards = false
      // Every card that left first, then every card now shown: a card that moved from a column
      // to another is in the map once, in its new place.
      for (const [id, list] of indexed)
        if (now.get(id) !== list) {
          changedCards = true
          for (const task of list) byId.delete(task.id)
        }
      for (const [id, list] of now)
        if (indexed.get(id) !== list) {
          changedCards = true
          for (const task of list) byId.set(task.id, task)
        }
      indexed = now
      return byId
    },
    byId,
    { equals: () => !changedCards },
  )
  const shown = () => columns().reduce((sum, entry) => sum + entry.taskCount, 0)
  const all = () =>
    filtered()
      ? // Not `total.data` until it is in: reading it earlier would suspend the whole board.
        ((total.isSuccess
          ? total.data.columns.reduce((sum, entry) => sum + entry.taskCount, 0)
          : undefined) ?? shown())
      : shown()
  const memberNames = createMemo(
    () =>
      new Map((members.data ?? []).map((member) => [member.userId as string, member.displayName])),
  )
  const labelNames = createMemo(
    () => new Map((labels.data ?? []).map((label) => [label.id as string, label.name])),
  )
  const taskName = (id: string) => {
    const task = tasks().get(id)
    return task === undefined ? "" : shortTaskRef(task.number)
  }

  const move = useMutation(() => moveTaskMutation(queryClient, props.boardId))
  const moveMany = useMutation(() => moveManyMutation(queryClient, props.boardId))
  const create = useMutation(() => createTaskMutation(queryClient, props.boardId))
  const bulk = useMutation(() => bulkActionMutation(queryClient, props.boardId))
  // One observer serves every column, and TanStack calls the callbacks given to `mutate` only for
  // the last call: each write waits on its own promise instead, so a column whose page was
  // overtaken by another column's still finishes loading.
  const loadMore = useMutation(() => loadMoreColumnMutation(queryClient, props.boardId, filters()))
  const [loading, setLoading] = createSignal<ReadonlySet<string>>(new Set())
  /** The page each column is loading, so a second ask waits for it instead of asking again. */
  const pages = new Map<string, Promise<void>>()
  const loadNext = (columnId: string): Promise<void> => {
    const pending = pages.get(columnId)
    if (pending !== undefined) return pending
    const cursor = column(columnId)?.nextCursor
    if (cursor === null || cursor === undefined) return Promise.resolve()
    setLoading(new Set([...loading(), columnId]))
    const page = loadMore
      .mutateAsync({ columnId: columnId as ColumnId, cursor })
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        pages.delete(columnId)
        setLoading(new Set([...loading()].filter((id) => id !== columnId)))
      })
    pages.set(columnId, page)
    return page
  }

  return {
    session,
    me: () => session.data?.userId,
    filters,
    filtered,
    view,
    members,
    labels,
    savedViews,
    tags,
    columns,
    column,
    lanes,
    tasks,
    taskName,
    shown,
    all,
    memberNames,
    labelNames,
    move: (request) => move.mutateAsync(request),
    moveMany: (input) => moveMany.mutateAsync(input),
    create: (input) => create.mutateAsync(input),
    bulk: (action) => bulk.mutateAsync(action),
    loading,
    loadNext,
  }
}
