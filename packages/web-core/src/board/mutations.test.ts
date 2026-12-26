import "../../test/dom.ts"
import { expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import type { BoardView } from "@audit/domain/tasks/schema"
import { apiRequests, serveApi } from "../../test/api.ts"
import { boardId, boardView, card, doing, taskId, todo } from "../../test/board-fixtures.ts"
import { keys } from "../queries.ts"
import { setToaster } from "../toast.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { moveTaskMutation, updateCardMutation } = await import("./mutations.ts")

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

test("a priority chosen on a card that changed elsewhere is saved on top of the other change", async () => {
  setToaster(() => {})
  const queryClient = new QueryClient()
  const stale = card("a", todo, "a", { version: 1 })
  const saved = { ...stale, priority: "high" as const, version: 3 }
  const versions: Array<unknown> = []
  serveApi(({ method, body }) => {
    if (method === "PATCH") {
      const version = (body as { version?: number }).version
      versions.push(version)
      return version === 2
        ? Response.json(saved)
        : Response.json({ _tag: "Conflict", message: "changed", current: {} }, { status: 409 })
    }
    if (method === "GET") {
      return Response.json({
        ...stale,
        title: "Renamed elsewhere",
        version: 2,
        description: null,
        creatorId: null,
        watching: false,
        watchers: [],
        relations: [],
        comments: [],
        activity: [],
        myRole: "editor",
      })
    }
    return undefined
  })
  const options = updateCardMutation(queryClient, boardId)
  const result = await options.mutationFn!(
    { taskId: stale.id, version: stale.version, priority: "high" },
    {} as never,
  )
  expect(result.priority).toBe("high")
  expect(versions).toEqual([1, 2])
  expect(apiRequests.find((request) => request.method === "PATCH")?.body).toEqual({
    priority: "high",
    version: 1,
  })
})
