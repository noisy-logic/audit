import type { BoardId, TaskId } from "@audit/domain/ids"
import type { BoardCardState, BoardView, ListTasksQuery } from "@audit/domain/tasks/schema"
import type { QueryClient, QueryKey } from "@tanstack/query-core"
import { callApi } from "../api.ts"
import { taskFilterOf } from "../queries.ts"
import { findTask } from "./model.ts"
import { applyBoardCard } from "./view.ts"

/** The filters a cached board view was asked with; the column counts' view has none. */
const filterOfKey = (key: QueryKey) => {
  const query = key[3]
  return typeof query === "object" && query !== null ? taskFilterOf(query as ListTasksQuery) : {}
}

/**
 * Brings one task up to date in every cached view of its board after it changed (elsewhere, or by
 * a write of this page that does not know where the card lands): one small request per set of
 * filters asks the server for the card as that board shows it, so a task the person may not see,
 * or one the filters leave out, never reaches the view. `version`, when known, skips the views
 * that already hold that version. A view whose request fails is loaded again whole, so it heals.
 */
export const syncBoardCard = async (
  queryClient: QueryClient,
  boardId: BoardId,
  taskId: TaskId,
  version?: number,
): Promise<void> => {
  const views = queryClient.getQueriesData<BoardView>({ queryKey: ["board", boardId, "view"] })
  const asked = new Map<string, Promise<BoardCardState>>()
  await Promise.all(
    views.map(async ([key, view]) => {
      if (view === undefined) return
      const held = findTask(view, taskId)
      if (version !== undefined && held !== undefined && held.version >= version) return
      const filter = filterOfKey(key)
      const id = JSON.stringify(filter)
      let state = asked.get(id)
      if (state === undefined) {
        state = callApi((api) =>
          api.tasks.boardCard({ params: { boardId, taskId }, query: filter }),
        )
        asked.set(id, state)
      }
      try {
        const answer = await state
        queryClient.setQueryData<BoardView>(key, (current) =>
          current === undefined ? current : applyBoardCard(current, taskId, answer),
        )
      } catch {
        await queryClient.invalidateQueries({ queryKey: key, exact: true })
      }
    }),
  )
}
