import "../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import { MutationObserver, type MutationObserverOptions, QueryClient } from "@tanstack/query-core"
import type { ColumnId } from "@audit/domain/ids"
import type { BoardView } from "@audit/domain/tasks/schema"
import { apiRequests, serveApi } from "../../test/api.ts"
import {
  boardId,
  boardView,
  card,
  columnsOf,
  doing,
  done,
  taskId,
  todo,
} from "../../test/board-fixtures.ts"
import { applyBoardCard } from "./view.ts"
import { keys } from "../queries.ts"
import { setToaster } from "../toast.ts"
// Loaded after dom.ts registers the Lingui macro mock.
const { moveManyMutation, moveTaskMutation, updateCardMutation } = await import("./mutations.ts")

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

/** Runs a board write as the page does, each call its own mutation (as `mutateAsync` makes them). */
const run = <TData, TVariables, TContext>(
  queryClient: QueryClient,
  options: MutationObserverOptions<TData, Error, TVariables, TContext>,
  variables: NoInfer<TVariables>,
) => new MutationObserver(queryClient, options).mutate(variables).catch(() => undefined)

const moveTo = (name: string, columnId: ColumnId, position: string) => ({
  taskId: taskId(name),
  columnId,
  afterTaskId: null,
  position,
  version: 1,
  columnCategory: "in_progress" as const,
})

/** The server refusing a move: the card changed meanwhile. */
const refused = () =>
  Response.json({ _tag: "Conflict", message: "changed", current: {} }, { status: 409 })

/** The card as the server answers a move: in its new place, one version on. */
const movedCard = (
  request: { taskId: string; columnId: string; version: number },
  position = "m",
) =>
  Response.json(card("a", request.columnId as ColumnId, position, { version: request.version + 1 }))

describe("moving cards", () => {
  test("a refused move puts back its card alone: a column it never touched keeps its object, and no copy of the board is kept", async () => {
    setToaster(() => {})
    serveApi(({ url }) =>
      url.pathname.endsWith("/move")
        ? Response.json({ _tag: "Forbidden", message: "no" }, { status: 403 })
        : undefined,
    )
    const queryClient = new QueryClient()
    const key = keys.boardView(boardId, {})
    queryClient.setQueryData(key, boardView())
    const untouched = queryClient.getQueryData<BoardView>(key)!.columns[2]
    const options = moveTaskMutation(queryClient, boardId)
    let context: unknown
    await run(
      queryClient,
      {
        ...options,
        onMutate: async (request, fn) => (context = await options.onMutate!(request, fn)),
      },
      moveTo("a", doing, "d"),
    )
    expect(columnsOf(queryClient.getQueryData<BoardView>(key))).toEqual(columnsOf(boardView()))
    expect(queryClient.getQueryData<BoardView>(key)!.columns[2]).toBe(untouched)
    expect(JSON.stringify(context)).not.toContain(taskId("b"))
  })

  test("two moves of a card in quick succession: the second goes out after the first, with the version the first got, and the card stays where the second put it", async () => {
    setToaster(() => {})
    const versions: Array<number> = []
    const second = Promise.withResolvers<Response>()
    serveApi(({ url, body }) => {
      if (!url.pathname.endsWith("/move")) return undefined
      const payload = body as { columnId: string; version: number }
      versions.push(payload.version)
      return versions.length === 1 ? movedCard({ taskId: "a", ...payload }, "d") : second.promise
    })
    const queryClient = new QueryClient()
    const key = keys.boardView(boardId, {})
    queryClient.setQueryData(key, boardView())
    const options = moveTaskMutation(queryClient, boardId)
    const first = run(queryClient, options, moveTo("a", doing, "d"))
    const next = run(queryClient, options, { ...moveTo("a", done, "e"), columnCategory: "done" })
    await first
    await Bun.sleep(0)
    // The first answer is in: the card is still where the second move shows it.
    expect(
      columnsOf(queryClient.getQueryData<BoardView>(key))?.map((column) => column.ids),
    ).toEqual([[taskId("b")], [taskId("c")], [taskId("a")]])
    expect(versions).toEqual([1, 2])
    second.resolve(movedCard({ taskId: "a", columnId: done, version: 2 }, "e"))
    await next
    const placed = queryClient.getQueryData<BoardView>(key)!.columns[2]!.tasks[0]
    expect(placed?.version).toBe(3)
    expect(
      columnsOf(queryClient.getQueryData<BoardView>(key))?.map((column) => column.count),
    ).toEqual([3, 1, 1])
  })

  test("a refused move leaves a later move of the card, and someone else's newer copy, where they are", async () => {
    setToaster(() => {})
    const answers: Array<PromiseWithResolvers<Response>> = []
    serveApi(({ url }) => {
      if (!url.pathname.endsWith("/move")) return undefined
      const answer = Promise.withResolvers<Response>()
      answers.push(answer)
      return answer.promise
    })
    const queryClient = new QueryClient()
    const key = keys.boardView(boardId, {})
    queryClient.setQueryData(key, boardView())
    const options = moveTaskMutation(queryClient, boardId)

    // A later move of the same card is shown when the first is refused.
    const first = run(queryClient, options, moveTo("a", doing, "d"))
    const second = run(queryClient, options, { ...moveTo("a", done, "e"), columnCategory: "done" })
    await Bun.sleep(0)
    answers[0]!.resolve(refused())
    await first
    expect(
      queryClient.getQueryData<BoardView>(key)!.columns[2]!.tasks.map((task) => task.id),
    ).toEqual([taskId("a")])
    await Bun.sleep(0)
    answers[1]!.resolve(refused())
    await second
    // Both refused: back where the server has it, not where the first move showed it.
    expect(columnsOf(queryClient.getQueryData<BoardView>(key))).toEqual(columnsOf(boardView()))

    // Someone else's change of the card arrives while a move of it waits for the server.
    queryClient.setQueryData(key, boardView())
    const third = run(queryClient, options, moveTo("b", doing, "d"))
    await Bun.sleep(0)
    queryClient.setQueryData<BoardView>(key, (view) =>
      applyBoardCard(view!, taskId("b"), {
        card: card("b", done, "z", { version: 2, title: "Renamed elsewhere" }),
        counts: [
          { columnId: todo, taskCount: 3 },
          { columnId: doing, taskCount: 1 },
          { columnId: done, taskCount: 1 },
        ],
      }),
    )
    answers[2]!.resolve(refused())
    await third
    const view = queryClient.getQueryData<BoardView>(key)!
    expect(view.columns[2]!.tasks[0]?.title).toBe("Renamed elsewhere")
    expect(columnsOf(view)?.map((column) => column.ids)).toEqual([
      [taskId("a")],
      [taskId("c")],
      [taskId("b")],
    ])
  })

  test("several cards moved at once show at the column's end and all come back when refused", async () => {
    setToaster(() => {})
    const answer = Promise.withResolvers<Response>()
    serveApi(({ url }) => (url.pathname.endsWith("/bulk/move") ? answer.promise : undefined))
    const queryClient = new QueryClient()
    const key = keys.boardView(boardId, {})
    queryClient.setQueryData(key, boardView())
    const moving = run(queryClient, moveManyMutation(queryClient, boardId), {
      taskIds: [taskId("b"), taskId("a")],
      columnId: doing,
    })
    await Bun.sleep(0)
    expect(columnsOf(queryClient.getQueryData<BoardView>(key))).toEqual([
      { ids: [], count: 2, over: false },
      { ids: [taskId("c"), taskId("b"), taskId("a")], count: 3, over: false },
      { ids: [], count: 0, over: false },
    ])
    answer.resolve(Response.json({ _tag: "Forbidden", message: "no" }, { status: 403 }))
    await moving
    expect(columnsOf(queryClient.getQueryData<BoardView>(key))).toEqual(columnsOf(boardView()))
  })
})
