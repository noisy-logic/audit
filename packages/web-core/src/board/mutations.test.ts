import "../../test/dom.ts"
import { expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import type { BoardView } from "@audit/domain/tasks/schema"
import { boardId, boardView, doing, taskId } from "../../test/board-fixtures.ts"
import { keys } from "../queries.ts"
import { setToaster } from "../toast.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { moveTaskMutation } = await import("./mutations.ts")

test("a move shows at once in every cached view and is undone when the server refuses it", async () => {
  setToaster(() => {})
  const queryClient = new QueryClient()
  const key = keys.boardView(boardId, {})
  const before = boardView()
  queryClient.setQueryData(key, before)
  const options = moveTaskMutation(queryClient, boardId)
  const card = before.columns[0]!.tasks[0]!
  const request = {
    taskId: taskId("a"),
    columnId: doing,
    afterTaskId: null,
    position: "a",
    version: card.version,
    columnCategory: "in_progress" as const,
  }
  const context = await options.onMutate!(request, {} as never)
  const moved = queryClient.getQueryData<BoardView>(key)
  expect(moved?.columns[1]?.tasks.some((task) => task.id === taskId("a"))).toBe(true)
  options.onError!(new Error("refused"), request, context, {} as never)
  expect(queryClient.getQueryData<BoardView>(key)).toEqual(before)
})
