import type { ColumnId, TaskId } from "@audit/domain/ids"
import { shortTaskRef } from "@audit/domain/projects/refs"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { MyTasksFilter, MyTasksView, TaskCard } from "@audit/domain/tasks/schema"
import { announce } from "@audit/web-core/announce"
import { callApi } from "@audit/web-core/api"
import { waitingDeletes } from "@audit/web-core/board/delete-later"
import { type BulkAction, bulkActionMutation } from "@audit/web-core/board/mutations"
import { labelsQuery, membersQuery, sessionQuery } from "@audit/web-core/queries"
import { categoryNames } from "@audit/web-core/tasks/labels"
import {
  appendCategoryPage,
  applyMyTaskState,
  fetchMyCategoryPage,
  mineKeys,
  myTasksViewQuery,
  syncMyTask,
} from "@audit/web-core/tasks/mine"
import { toast } from "@audit/web-core/toast"
import { t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createMemo, createSignal, type Accessor } from "solid-js"
import type { BoardColumn, Lanes } from "../board/board-data.ts"
import type { GridData } from "../board/board-grid.tsx"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { useQuerySignal, type QuerySignal } from "../lib/query-signal.ts"
import { fromStore } from "../lib/reactive.ts"

/** Folded until the person opens them: what is settled matters least here. */
export const FOLDED_CATEGORIES: ReadonlyArray<ColumnCategory> = ["done", "canceled"]

/** My tasks as a board whose columns are the column categories. */
export interface MyTasksData extends GridData {
  readonly view: QuerySignal<MyTasksView>
  readonly shown: Accessor<number>
  /** Of those, the ones still open: what home counts as the person's tasks. */
  readonly open: Accessor<number>
  readonly bulk: (action: BulkAction) => Promise<unknown>
  /**
   * Moves cards to the first column of `category` on each one's board, and says so. Refused,
   * with a message, for every card whose project has no column of that category.
   */
  readonly moveTo: (ids: ReadonlyArray<string>, category: string) => CategoryMove
}

/** The first column of each category per board (`boardId:category`), from a My tasks view. */
export type CategoryTargets = ReadonlyMap<string, ColumnId>

/** The cards a move to a category takes along, and when the server's word on them is in. */
export interface CategoryMove {
  readonly moved: ReadonlyArray<string>
  readonly done: Promise<void>
}

/**
 * The first column of each category on the boards of `cards`, from each board's columns (cached
 * once asked for), for a move from where no My tasks board is loaded: the list.
 */
export const boardTargets = async (
  queryClient: QueryClient,
  cards: ReadonlyArray<TaskCard>,
): Promise<CategoryTargets> => {
  const boards = await Promise.all(
    [...new Set(cards.map((card) => card.boardId))].map((boardId) =>
      queryClient.ensureQueryData(boardColumnsQuery(boardId)),
    ),
  )
  const targets = new Map<string, ColumnId>()
  // A board's columns come in their order: the first of a category is the one a card goes to.
  for (const board of boards)
    for (const column of board.columns) {
      const key = `${board.boardId}:${column.category}`
      if (!targets.has(key)) targets.set(key, column.id)
    }
  return targets
}

export const targetsOf = (view: MyTasksView | undefined): CategoryTargets =>
  new Map(
    (view?.targets ?? []).map((target) => [
      `${target.boardId}:${target.category}`,
      target.columnId,
    ]),
  )

/**
 * Moves cards to the first column of `category` on each one's board, at once on screen, and
 * says so. A card whose project has no column of that category stays, and a message says why.
 * Then the server's word on each comes in, as anyone else's change would bring it. Gives the
 * ids of the cards that move at once, and settles once the server's word on them is in.
 */
export const moveToCategory = (
  queryClient: QueryClient,
  options: {
    readonly cards: ReadonlyArray<TaskCard>
    readonly category: ColumnCategory
    readonly targets: CategoryTargets
    readonly filter: MyTasksFilter
  },
): CategoryMove => {
  const { category, targets } = options
  const name = categoryNames()[category]
  const nameOf = (card: TaskCard) => card.ref ?? shortTaskRef(card.number)
  const moving = options.cards.filter((card) => card.columnCategory !== category)
  const refused = moving.filter((card) => !targets.has(`${card.boardId}:${category}`))
  if (refused.length > 0) {
    const message =
      refused.length === 1
        ? t`${nameOf(refused[0]!)} stays where it is: its project has no ${name} column.`
        : t`${refused.length} tasks stay where they are: their projects have no ${name} column.`
    toast({ tone: "error", title: message })
    announce(message)
  }
  const going = moving.filter((card) => !refused.includes(card))
  if (going.length === 0) return { moved: [], done: Promise.resolve() }
  announce(
    going.length === 1
      ? t`Moved ${nameOf(going[0]!)} to ${name}.`
      : t`Moved ${going.length} tasks to ${name}.`,
  )
  const byColumn = new Map<ColumnId, TaskId[]>()
  for (const card of going) {
    const columnId = targets.get(`${card.boardId}:${category}`)!
    byColumn.set(columnId, [...(byColumn.get(columnId) ?? []), card.id])
    queryClient.setQueryData<MyTasksView>(mineKeys.view(options.filter), (current) =>
      current === undefined
        ? current
        : applyMyTaskState(
            current,
            card.id,
            { ...card, columnCategory: category, columnId },
            current.categories.map((entry) => ({
              category: entry.category,
              taskCount:
                entry.taskCount +
                (entry.category === category ? 1 : 0) -
                (entry.category === card.columnCategory ? 1 : 0),
            })),
          ),
    )
  }
  return {
    moved: going.map((card) => card.id),
    done: sendMoves(queryClient, byColumn, going),
  }
}

/** Sends the moves, one request per column, then asks for each card as the server has it. */
const sendMoves = async (
  queryClient: QueryClient,
  byColumn: ReadonlyMap<ColumnId, ReadonlyArray<TaskId>>,
  going: ReadonlyArray<TaskCard>,
) => {
  try {
    await Promise.all(
      [...byColumn].map(([columnId, taskIds]) =>
        taskIds.length === 1
          ? callApi((api) =>
              api.tasks.move({ params: { taskId: taskIds[0]! }, payload: { columnId } }),
            )
          : callApi((api) => api.tasks.bulkMove({ payload: { taskIds, columnId } })),
      ),
    )
  } catch {
    toast({ tone: "error", title: t`Could not move the tasks. They are back where they were.` })
  }
  await Promise.all(going.map((card) => syncMyTask(queryClient, card.id)))
}

const categoryOf = new WeakMap<MyTasksView["categories"][number], BoardColumn>()

/**
 * My tasks under `filter` by column category, shaped as the board's columns so the board's grid,
 * selection, keys and panel draw them: each column keeps its object while its cards do not
 * change, so a live change redraws one column.
 */
export const useMyTasksData = (
  filter: Accessor<MyTasksFilter>,
  filtered: Accessor<boolean>,
): MyTasksData => {
  const queryClient = useQueryClient()
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const view = useQuerySignal(() => ({
    ...myTasksViewQuery(filter()),
    placeholderData: (previous: MyTasksView | undefined) => previous,
    structuralSharing: false,
  }))
  const members = useQuery(() => membersQuery)
  const projectId = () => filter().projectId
  // Read once in: a project chosen as a filter would otherwise take the board off while they come.
  const labels = useQuery(() => ({
    ...labelsQuery(projectId() ?? ("" as never)),
    enabled: projectId() !== undefined,
  }))

  const waiting = fromStore(waitingDeletes)
  const columns = createMemo((): ReadonlyArray<BoardColumn> => {
    const names = categoryNames()
    const hidden = waiting()
    return (view.data?.categories ?? []).map((entry) => {
      const known = hidden.size === 0 ? categoryOf.get(entry) : undefined
      if (known !== undefined && known.name === names[entry.category]) return known
      const tasks =
        hidden.size === 0 ? entry.tasks : entry.tasks.filter((task) => !hidden.has(task.id))
      const column: BoardColumn = {
        id: entry.category as string as ColumnId,
        name: names[entry.category],
        category: entry.category,
        position: "",
        wipLimit: null,
        overWipLimit: false,
        taskCount: entry.taskCount - (entry.tasks.length - tasks.length),
        tasks,
        nextCursor: entry.nextCursor,
      }
      if (hidden.size === 0) categoryOf.set(entry, column)
      return column
    })
  })
  const column = (id: string | undefined) => columns().find((entry) => entry.id === id)
  // The server's order, which is not the cards' position: each column's ids as they come.
  const laneIds = new WeakMap<ReadonlyArray<TaskCard>, ReadonlyArray<string>>()
  const lanes = createMemo<Lanes>((previous) => {
    let same = Object.keys(previous).length === columns().length
    const next: Record<string, ReadonlyArray<string>> = {}
    for (const entry of columns()) {
      let ids = laneIds.get(entry.tasks)
      if (ids === undefined) {
        ids = entry.tasks.map((task): string => task.id)
        laneIds.set(entry.tasks, ids)
      }
      const before = previous[entry.id]
      // The same cards in the same order keep the lane: its column lays nothing out again.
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
  const tasks = createMemo(
    () =>
      new Map(columns().flatMap((entry) => entry.tasks.map((task) => [task.id as string, task]))),
  )
  const taskName = (id: string) => {
    const task = tasks().get(id)
    return task === undefined ? "" : (task.ref ?? shortTaskRef(task.number))
  }
  const memberNames = createMemo(
    () =>
      new Map((members.data ?? []).map((member) => [member.userId as string, member.displayName])),
  )
  const labelNames = createMemo(
    () =>
      new Map(
        ((labels.isPending ? undefined : labels.data) ?? []).map((label) => [
          label.id as string,
          label.name,
        ]),
      ),
  )
  // Where a card dropped on a category goes, per board.
  const targets = createMemo(() => targetsOf(view.data))
  const moveTo = (ids: ReadonlyArray<string>, category: string) =>
    moveToCategory(queryClient, {
      cards: ids.flatMap((id) => tasks().get(id) ?? []),
      category: category as ColumnCategory,
      targets: targets(),
      filter: filter(),
    })
  const bulk = useMutation(() => bulkActionMutation(queryClient, null))
  const [loading, setLoading] = createSignal<ReadonlySet<string>>(new Set())
  const pages = new Map<string, Promise<void>>()
  const loadNext = (columnId: string): Promise<void> => {
    const pending = pages.get(columnId)
    if (pending !== undefined) return pending
    const cursor = column(columnId)?.nextCursor
    if (cursor === null || cursor === undefined) return Promise.resolve()
    const asked = filter()
    setLoading(new Set([...loading(), columnId]))
    const page = fetchMyCategoryPage(asked, columnId as ColumnCategory, cursor)
      .then(
        (next) =>
          void queryClient.setQueryData<MyTasksView>(mineKeys.view(asked), (current) =>
            current === undefined
              ? current
              : appendCategoryPage(current, columnId as ColumnCategory, next),
          ),
        () => toast({ tone: "error", title: t`Could not load more tasks.` }),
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
    view,
    members,
    tasks,
    columns,
    column,
    lanes,
    taskName,
    memberNames,
    labelNames,
    shown: () => columns().reduce((sum, entry) => sum + entry.taskCount, 0),
    open: () =>
      columns().reduce(
        (sum, entry) => (FOLDED_CATEGORIES.includes(entry.category) ? sum : sum + entry.taskCount),
        0,
      ),
    filtered,
    loading,
    loadNext,
    bulk: (action) => bulk.mutateAsync(action),
    moveTo,
  }
}
