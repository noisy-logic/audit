/**
 * Editing one field of a task (its panel or page): the change shows at once in the task and on
 * every cached board, and goes back if the server refuses it. A change that crossed someone
 * else's edit is sent again on top of theirs: each request carries only the fields this person
 * changed, so nothing of the other edit is undone.
 */
import { t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import type { TaskId } from "@audit/domain/ids"
import type { BoardView, TaskCard, TaskDetail, UpdateTaskInput } from "@audit/domain/tasks/schema"
import { callApi } from "../api.ts"
import { placeCard } from "../board/model.ts"
import { errorKind } from "../errors.ts"
import { keys, taskDetailQuery } from "../queries.ts"
import { mutationOptions } from "../query.ts"
import { toast } from "../toast.ts"

/** The fields of a patch, without the version it was made on. */
export type TaskPatch = Omit<UpdateTaskInput, "version">

const send = (taskId: TaskId, patch: TaskPatch, version: number | undefined) =>
  callApi((api) =>
    api.tasks.update({
      params: { taskId },
      payload: version === undefined ? patch : { ...patch, version },
    }),
  )

/**
 * Saves `patch` on the task as it was at `version`. When someone else changed the task since,
 * the patch goes again on top of their version: it carries only what this person changed, so
 * their choice is kept without undoing the other edit.
 */
export const saveTaskPatch = async (
  queryClient: QueryClient,
  taskId: TaskId,
  patch: TaskPatch,
  version: number | undefined,
): Promise<TaskCard> => {
  try {
    return await send(taskId, patch, version)
  } catch (error) {
    if (errorKind(error) !== "conflict") throw error
    const latest = await queryClient.fetchQuery({ ...taskDetailQuery(taskId), staleTime: 0 })
    return send(taskId, patch, latest.version)
  }
}

/** Puts a card the server returned on every cached view of its board. */
export const placeOnBoards = (queryClient: QueryClient, card: TaskCard): void => {
  for (const [key, view] of queryClient.getQueriesData<BoardView>({
    queryKey: ["board", card.boardId, "view"],
  })) {
    if (view !== undefined) queryClient.setQueryData(key, placeCard(view, card))
  }
}

export const updateTaskMutation = (queryClient: QueryClient, taskId: TaskId) =>
  mutationOptions({
    mutationFn: (patch: TaskPatch): Promise<TaskCard> =>
      saveTaskPatch(
        queryClient,
        taskId,
        patch,
        queryClient.getQueryData<TaskDetail>(keys.task(taskId))?.version,
      ),
    onMutate: async (patch: TaskPatch) => {
      await queryClient.cancelQueries({ queryKey: keys.task(taskId), exact: true })
      const before = queryClient.getQueryData<TaskDetail>(keys.task(taskId))
      if (before !== undefined) {
        queryClient.setQueryData<TaskDetail>(keys.task(taskId), { ...before, ...patch })
      }
      return { before }
    },
    onSuccess: (card: TaskCard) => {
      queryClient.setQueryData<TaskDetail>(keys.task(taskId), (detail) =>
        detail === undefined ? detail : { ...detail, ...card },
      )
      placeOnBoards(queryClient, card)
      void queryClient.invalidateQueries({ queryKey: keys.task(taskId) })
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
      void queryClient.invalidateQueries({ queryKey: keys.mine })
    },
    onError: (error, _patch, context) => {
      if (context?.before !== undefined) queryClient.setQueryData(keys.task(taskId), context.before)
      toast({
        tone: "error",
        title:
          errorKind(error) === "forbidden"
            ? t`You cannot edit this task.`
            : errorKind(error) === "validation"
              ? t`That value was not accepted.`
              : t`Could not save the change.`,
      })
    },
  })
