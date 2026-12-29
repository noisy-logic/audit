/**
 * The board's writes as mutation options over a query-core client: a move shows at once in every
 * cached view of the board and is rolled back if the server refuses it; edits and new tasks land
 * in place; a further page of a column joins its view.
 */
import { t } from "@lingui/core/macro"
import type { QueryClient, QueryKey } from "@tanstack/query-core"
import type { BoardId, ColumnId, LabelId, TaskId, UserId } from "@audit/domain/ids"
import type { BoardView, ListTasksQuery, Priority, TaskCard } from "@audit/domain/tasks/schema"
import { announce } from "../announce.ts"
import { callApi } from "../api.ts"
import { shortTaskRef } from "@audit/domain/projects/refs"
import { errorKind } from "../errors.ts"
import { fetchColumnPage, keys } from "../queries.ts"
import { mutationOptions } from "../query.ts"
import { toast } from "../toast.ts"
import {
  optimisticMove,
  optimisticMoveMany,
  placeCard,
  undoMoves,
  type MoveRequest,
  type ShownMove,
} from "./model.ts"
import { saveTaskPatch } from "../tasks/update.ts"
import { syncBoardCard } from "./card-sync.ts"
import { appendColumnPage } from "./view.ts"

/** Prefix matching every cached board view of one board (all query variants). */
const viewsKey = (boardId: BoardId) => ["board", boardId, "view"] as const

/**
 * What a move changed in each cached view, to put back if the server refuses it: only the moved
 * cards, never a copy of the board (a board of thousands of cards would be copied on each move).
 */
interface ShownMoves {
  readonly views: ReadonlyArray<readonly [QueryKey, ReadonlyArray<ShownMove>]>
}

/** Shows `change` in every cached view of the board at once; returns what it changed. */
const showMoves = async (
  queryClient: QueryClient,
  boardId: BoardId,
  change: (view: BoardView) => { view: BoardView; moves: ReadonlyArray<ShownMove> },
): Promise<ShownMoves> => {
  await queryClient.cancelQueries({ queryKey: viewsKey(boardId) })
  const views: Array<readonly [QueryKey, ReadonlyArray<ShownMove>]> = []
  for (const [key, view] of queryClient.getQueriesData<BoardView>({
    queryKey: viewsKey(boardId),
  })) {
    if (view === undefined) continue
    const next = change(view)
    if (next.moves.length === 0) continue
    queryClient.setQueryData(key, next.view)
    views.push([key, next.moves])
  }
  return { views }
}

const undoShownMoves = (queryClient: QueryClient, shown: ShownMoves | undefined) => {
  for (const [key, moves] of shown?.views ?? [])
    queryClient.setQueryData<BoardView>(key, (view) =>
      view === undefined ? view : undoMoves(view, moves),
    )
}

/**
 * This page's moves of each card: how many wait for the server, the card as the server last had
 * it while they wait, and the version the server gave the last one. Moves of one board go out one
 * after the other (their mutation scope), so a second move of a card made before the first was
 * answered is sent with the version the first one got, instead of being refused as a conflict
 * with itself; and a refused move puts the card back where the server has it, not where an
 * earlier move still on its way showed it.
 */
interface OwnMoves {
  readonly waiting: Map<string, number>
  readonly origins: Map<string, TaskCard>
  readonly versions: Map<string, number>
}
const ownMovesByClient = new WeakMap<QueryClient, OwnMoves>()
const ownMoves = (queryClient: QueryClient): OwnMoves => {
  let own = ownMovesByClient.get(queryClient)
  if (own === undefined) {
    own = { waiting: new Map(), origins: new Map(), versions: new Map() }
    ownMovesByClient.set(queryClient, own)
  }
  return own
}
/** One queue per board for its moves, single or several cards. */
const movesScope = (boardId: BoardId) => ({ id: `board-moves:${boardId}` })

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
    scope: movesScope(boardId),
    mutationFn: (request: MoveRequest) =>
      callApi((api) =>
        api.tasks.move({
          params: { taskId: request.taskId },
          payload: {
            columnId: request.columnId,
            ...(request.afterTaskId === undefined ? {} : { afterTaskId: request.afterTaskId }),
            version: Math.max(
              request.version,
              ownMoves(queryClient).versions.get(request.taskId) ?? 0,
            ),
          },
        }),
      ),
    onMutate: async (request: MoveRequest) => {
      const own = ownMoves(queryClient)
      own.waiting.set(request.taskId, (own.waiting.get(request.taskId) ?? 0) + 1)
      const shown = await showMoves(queryClient, boardId, (view) => optimisticMove(view, request))
      const before = shown.views[0]?.[1][0]?.before
      if (before !== undefined && !own.origins.has(request.taskId))
        own.origins.set(request.taskId, before)
      return shown
    },
    onSuccess: (card: TaskCard) => {
      const own = ownMoves(queryClient)
      own.versions.set(card.id, card.version)
      // A later move of the card is on its way: the card stays where that one shows it, and goes
      // back here if that one is refused.
      if ((own.waiting.get(card.id) ?? 0) > 1) return void own.origins.set(card.id, card)
      for (const [key, view] of queryClient.getQueriesData<BoardView>({
        queryKey: viewsKey(boardId),
      })) {
        if (view !== undefined) queryClient.setQueryData(key, placeCard(view, card))
      }
    },
    onSettled: (_card, _error, request) => {
      const { waiting, origins } = ownMoves(queryClient)
      const left = (waiting.get(request.taskId) ?? 1) - 1
      if (left > 0) return void waiting.set(request.taskId, left)
      waiting.delete(request.taskId)
      origins.delete(request.taskId)
    },
    onError: (error, request, context) => {
      // Where the server has the card: an earlier move of it may have been answered meanwhile.
      const origin = ownMoves(queryClient).origins.get(request.taskId)
      undoShownMoves(
        queryClient,
        origin === undefined || context === undefined
          ? context
          : {
              views: context.views.map(([key, moves]) => [
                key,
                moves.map((move) => ({ ...move, before: origin })),
              ]),
            },
      )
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
    scope: movesScope(boardId),
    mutationFn: ({ taskIds, columnId }: { taskIds: ReadonlyArray<TaskId>; columnId: ColumnId }) =>
      callApi((api) => api.tasks.bulkMove({ payload: { taskIds: [...taskIds], columnId } })),
    onMutate: ({ taskIds, columnId }) =>
      showMoves(queryClient, boardId, (view) => optimisticMoveMany(view, taskIds, columnId)),
    onError: (_error, _input, context) => {
      undoShownMoves(queryClient, context)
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
        queryClient.invalidateQueries({ queryKey: ["task-list"] }),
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
      // On its board, inside its project: by number, as the board's other messages say it.
      announce(t`Added ${shortTaskRef(task.number)}: ${task.title}`)
      await syncBoardCard(queryClient, boardId, task.id)
    },
    onError: (_error, { title }) => {
      toast({ tone: "error", title: t`Could not create the task.`, description: title })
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
