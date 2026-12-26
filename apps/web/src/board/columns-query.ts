import type { BoardId } from "@audit/domain/ids"
import { callApi } from "@audit/web-core/api"
import { queryOptions } from "@tanstack/solid-query"

/**
 * A board's columns and their counts without their cards (one card per column comes along): the
 * task page's status choices and the board's "Showing N of M" read this, not the whole board.
 */
export const boardColumnsQuery = (boardId: BoardId) =>
  queryOptions({
    queryKey: ["board", boardId, "view", "total"] as const,
    queryFn: () => callApi((api) => api.tasks.board({ params: { boardId }, query: { limit: 1 } })),
  })
