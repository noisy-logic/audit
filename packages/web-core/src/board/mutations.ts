/**
 * The board's writes as mutation options over a query-core client: a move shows at once in every
 * cached view of the board and is rolled back if the server refuses it; edits and new tasks land
 * in place; a further page of a column joins its view.
 */
import { t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import type { BoardId, ColumnId, LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { BoardView, ListTasksQuery, Priority, TaskCard } from "@audit/domain/tasks/schema"
import { announce } from "../announce.ts"
import { callApi } from "../api.ts"
import { errorKind } from "../errors.ts"
import { fetchColumnPage, keys } from "../queries.ts"
import { mutationOptions } from "../query.ts"
import { toast } from "../toast.ts"
import { keyBetween } from "@audit/domain/ordering"
import { findTask, optimisticMove, placeCard, type MoveRequest } from "./model.ts"
import { saveTaskPatch } from "../tasks/update.ts"
import { syncBoardCard } from "./card-sync.ts"
import { appendColumnPage } from "./view.ts"

/** Prefix matching every cached board view of one board (all query variants). */
const viewsKey = (boardId: BoardId) => ["board", boardId, "view"] as const

export type BulkAction =
  | { readonly _tag: "move"; readonly taskIds: ReadonlyArray<TaskId>; readonly columnId: ColumnId }
  | {
      readonly _tag: "assign"
      readonly taskIds: ReadonlyArray<TaskId>
      readonly add: ReadonlyArray<UserId>
    }
  | {
      readonly _tag: "label"
      readonly taskIds: ReadonlyArray<TaskId>
      readonly add: ReadonlyArray<LabelId>
    }
  | { readonly _tag: "delete"; readonly taskIds: ReadonlyArray<TaskId> }

export interface UpdateCardInput {
  readonly taskId: TaskId
  readonly version: number
  readonly assignees?: ReadonlyArray<UserId>
  readonly labels?: ReadonlyArray<LabelId>
  readonly priority?: Priority
}

export const moveTaskMutation = (queryClient: QueryClient, boardId: BoardId) =>
  mutationOptions({
    mutationFn: (request: MoveRequest) =>
      callApi((api) =>
        api.tasks.move({
          params: { taskId: request.taskId },
          payload: {
            columnId: request.columnId,
            ...(request.afterTaskId === undefined ? {} : { afterTaskId: request.afterTaskId }),
            version: request.version,
          },
        }),
      ),
    onMutate: async (request: MoveRequest) => {
      await queryClient.cancelQueries({ queryKey: viewsKey(boardId) })
      const snapshot = queryClient.getQueriesData<BoardView>({ queryKey: viewsKey(boardId) })
      for (const [key, view] of snapshot) {
        if (view !== undefined) queryClient.setQueryData(key, optimisticMove(view, request))
      }
      return { snapshot }
    },
    onSuccess: (card: TaskCard) => {
      for (const [key, view] of queryClient.getQueriesData<BoardView>({
        queryKey: viewsKey(boardId),
      })) {
        if (view !== undefined) queryClient.setQueryData(key, placeCard(view, card))
      }
    },
    onError: (error, _request, context) => {
      for (const [key, view] of context?.snapshot ?? []) {
        if (view !== undefined) queryClient.setQueryData(key, view)
      }
      toast({
        tone: "error",
        title:
          errorKind(error) === "conflict"
            ? t`This task changed elsewhere. The board was refreshed.`
            : errorKind(error) === "forbidden"
              ? t`You cannot move this task.`
              : t`Could not move the task.`,
      })
      void queryClient.invalidateQueries({ queryKey: viewsKey(boardId) })
    },
  })

export const updateCardMutation = (queryClient: QueryClient, boardId: BoardId) =>
  mutationOptions({
    // The card may be older than the task: a change elsewhere does not undo this person's choice.
    mutationFn: (input: UpdateCardInput) =>
      saveTaskPatch(
        queryClient,
        input.taskId,
        {
          ...(input.assignees === undefined ? {} : { assignees: [...input.assignees] }),
          ...(input.labels === undefined ? {} : { labels: [...input.labels] }),
          ...(input.priority === undefined ? {} : { priority: input.priority }),
        },
        input.version,
      ),
    onSuccess: (card: TaskCard) => {
      for (const [key, view] of queryClient.getQueriesData<BoardView>({
        queryKey: viewsKey(boardId),
      })) {
        if (view !== undefined) queryClient.setQueryData(key, placeCard(view, card))
      }
      void queryClient.invalidateQueries({ queryKey: ["task", card.id] })
    },
    onError: (error) => {
      toast({
        tone: "error",
        title:
          errorKind(error) === "conflict"
            ? t`This task changed elsewhere. Reload and try again.`
            : t`Could not update the task.`,
      })
      void queryClient.invalidateQueries({ queryKey: viewsKey(boardId) })
    },
  })

/** Several cards moved together: they show at once at the end of the column, as the server puts them. */
export const moveManyMutation = (queryClient: QueryClient, boardId: BoardId) =>
  mutationOptions({
    mutationFn: ({ taskIds, columnId }: { taskIds: ReadonlyArray<TaskId>; columnId: ColumnId }) =>
      callApi((api) => api.tasks.bulkMove({ payload: { taskIds: [...taskIds], columnId } })),
    onMutate: async ({ taskIds, columnId }) => {
      await queryClient.cancelQueries({ queryKey: viewsKey(boardId) })
      const snapshot = queryClient.getQueriesData<BoardView>({ queryKey: viewsKey(boardId) })
      for (const [key, view] of snapshot) {
        const column = view?.columns.find((candidate) => candidate.id === columnId)
        if (view === undefined || column === undefined) continue
        let next = view
        let last = column.tasks.at(-1)?.position ?? null
        for (const taskId of taskIds) {
          const task = findTask(next, taskId)
          if (task === undefined) continue
          const position = keyBetween(last, null)
          last = position
          next = placeCard(next, { ...task, columnId, columnCategory: column.category, position })
        }
        queryClient.setQueryData(key, next)
      }
      return { snapshot }
    },
    onError: (_error, _input, context) => {
      for (const [key, view] of context?.snapshot ?? []) {
        if (view !== undefined) queryClient.setQueryData(key, view)
      }
      toast({ tone: "error", title: t`Could not move the tasks.` })
    },
    // Each card as the server placed it: past what a column has loaded, it waits for its page.
    onSettled: (_result, _error, { taskIds }) =>
      Promise.all(taskIds.map((taskId) => syncBoardCard(queryClient, boardId, taskId))),
  })

/** Bulk changes; `null` when the tasks may sit on several boards (My tasks). */
export const bulkActionMutation = (queryClient: QueryClient, boardId: BoardId | null) =>
  mutationOptions({
    mutationFn: (action: BulkAction) => {
      switch (action._tag) {
        case "move":
          return callApi((api) =>
            api.tasks.bulkMove({
              payload: { taskIds: [...action.taskIds], columnId: action.columnId },
            }),
          )
        case "assign":
          return callApi((api) =>
            api.tasks.bulkAssign({
              payload: { taskIds: [...action.taskIds], add: [...action.add], remove: [] },
            }),
          )
        case "label":
          return callApi((api) =>
            api.tasks.bulkLabel({
              payload: { taskIds: [...action.taskIds], add: [...action.add], remove: [] },
            }),
          )
        case "delete":
          return callApi((api) =>
            api.tasks.bulkDelete({ payload: { taskIds: [...action.taskIds] } }),
          )
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: boardId === null ? ["board"] : ["board", boardId],
        }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: keys.mine }),
      ])
    },
    onError: () => {
      toast({ tone: "error", title: t`The bulk action failed. Nothing was changed.` })
    },
  })

/** A task to create from the board: one object, so the title and column can never trade places. */
export interface NewTaskInput {
  readonly title: string
  readonly columnId: ColumnId
}

export const createTaskMutation = (queryClient: QueryClient, boardId: BoardId) =>
  mutationOptions({
    mutationFn: ({ title, columnId }: NewTaskInput) =>
      callApi((api) => api.tasks.create({ params: { boardId }, payload: { title, columnId } })),
    onSuccess: async (task) => {
      // Quick add keeps focus in its field: the new card appearing elsewhere needs saying.
      announce(t`Added ${task.key}: ${task.title}`)
      await syncBoardCard(queryClient, boardId, task.id)
    },
    onError: () => {
      toast({ tone: "error", title: t`Could not create the task.` })
    },
  })

/** Loads the next page of one column into the cached view of this board query. */
export const loadMoreColumnMutation = (
  queryClient: QueryClient,
  boardId: BoardId,
  query: ListTasksQuery,
) =>
  mutationOptions({
    mutationFn: ({ columnId, cursor }: { readonly columnId: ColumnId; readonly cursor: string }) =>
      fetchColumnPage(boardId, columnId, query, cursor),
    onSuccess: (page, { columnId }) => {
      queryClient.setQueryData<BoardView>(keys.boardView(boardId, query), (view) =>
        view === undefined ? view : appendColumnPage(view, columnId, page),
      )
    },
    onError: () => {
      toast({ tone: "error", title: t`Could not load more tasks.` })
    },
  })
