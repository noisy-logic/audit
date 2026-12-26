import { useMutation, useQueryClient } from "@tanstack/react-query"
import type { BoardId } from "@audit/domain/ids"
import type { ListTasksQuery } from "@audit/domain/tasks/schema"
import {
  bulkActionMutation,
  createTaskMutation,
  loadMoreColumnMutation,
  moveTaskMutation,
  updateCardMutation,
} from "@audit/web-core/board/mutations"

export const useMoveTask = (boardId: BoardId) =>
  useMutation(moveTaskMutation(useQueryClient(), boardId))

export const useUpdateCard = (boardId: BoardId) =>
  useMutation(updateCardMutation(useQueryClient(), boardId))

/** Bulk changes; `null` when the tasks may sit on several boards (My tasks). */
export const useBulkAction = (boardId: BoardId | null) =>
  useMutation(bulkActionMutation(useQueryClient(), boardId))

export const useCreateTask = (boardId: BoardId) =>
  useMutation(createTaskMutation(useQueryClient(), boardId))

/** Loads the next page of one column into the cached view of this board query. */
export const useLoadMoreColumn = (boardId: BoardId, query: ListTasksQuery) =>
  useMutation(loadMoreColumnMutation(useQueryClient(), boardId, query))
