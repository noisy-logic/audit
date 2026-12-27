/**
 * The board's data as its parts read it: what a change of the cached view redraws, the cards a
 * delete with Undo holds back, and a change of filters.
 */
import "../../../packages/web-core/test/dom.ts"
import { describe, expect, test } from "bun:test"
import type { BoardView } from "@audit/domain/tasks/schema"
import { deleteTasksLater } from "@audit/web-core/board/delete-later"
import { placeCard } from "@audit/web-core/board/model"
import { keys } from "@audit/web-core/queries"
import { type Notice, setToaster } from "@audit/web-core/toast"
import { QueryClient, QueryClientProvider } from "@tanstack/solid-query"
import { createSignal, Suspense } from "solid-js"
import { render } from "../../../packages/kit/test/dom.ts"
import { serveApi } from "../../../packages/web-core/test/api.ts"
import {
  boardId,
  boardView,
  card,
  doing,
  done,
  projectId,
  taskId,
  todo,
} from "../../../packages/web-core/test/board-fixtures.ts"
import { type BoardData, useBoardData } from "../src/board/board-data.ts"
import type { BoardSearch } from "../src/board/board-search.ts"

const project = { id: projectId, key: "OPS", name: "Ops" } as never

/** The board's data over `queryClient`, with the address `search`. */
const mount = (queryClient: QueryClient, search: () => BoardSearch = () => ({})) => {
  let data: BoardData | undefined
  const Probe = () => {
    data = useBoardData({ project, boardId, search })
    return <p>{data.view.data === undefined ? "" : "board"}</p>
  }
  const shown = render(() => (
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<p>loading</p>}>
        <Probe />
      </Suspense>
    </QueryClientProvider>
  ))
  return { ...shown, data: () => data! }
}

const seeded = () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // The route loads these before the board renders; the board waits for them.
  queryClient.setQueryData(keys.members, [])
  queryClient.setQueryData(keys.labels(projectId), [])
  queryClient.setQueryData(keys.boardView(boardId, {}), boardView())
  return queryClient
}

describe("the board's data", () => {
  test("a move changes the lanes of the columns it touched; a column it left alone, and an edit that keeps the order, change none", () => {
    serveApi(() => undefined)
    const queryClient = seeded()
    const { data } = mount(queryClient)
    const before = data().lanes()
    queryClient.setQueryData<BoardView>(keys.boardView(boardId, {}), (view) =>
      placeCard(view!, card("a", doing, "d")),
    )
    const after = data().lanes()
    expect(after[done]).toBe(before[done]!)
    expect(after[todo]).toEqual([taskId("b")])
    expect(after[doing]).toEqual([taskId("c"), taskId("a")])
    expect(data().tasks().get(taskId("a"))?.columnId).toBe(doing)

    queryClient.setQueryData<BoardView>(keys.boardView(boardId, {}), (view) =>
      placeCard(view!, card("a", doing, "d", { title: "Renamed" })),
    )
    expect(data().lanes()).toBe(after)
    expect(data().tasks().get(taskId("a"))?.title).toBe("Renamed")
    expect(data().taskKey(taskId("a"))).toBe("OPS-a")
  })

  test("a card whose delete waits on Undo leaves the board, and Undo brings it back", () => {
    serveApi(() => undefined)
    const notices: Array<Notice> = []
    setToaster((notice) => void notices.push(notice))
    const queryClient = seeded()
    const { data } = mount(queryClient)
    deleteTasksLater(queryClient, boardId, [taskId("a")], "OPS-a")
    expect(data().tasks().has(taskId("a"))).toBe(false)
    expect(data().lanes()[todo]).toEqual([taskId("b")])
    expect(data().column(todo)?.taskCount).toBe(3)
    notices.at(-1)?.action?.onClick()
    expect(data().tasks().get(taskId("a"))?.key).toBe("OPS-a")
    expect(data().lanes()[todo]).toEqual([taskId("a"), taskId("b")])
  })

  test("a change of filters keeps the board on screen, marked, until the matching cards are in", async () => {
    const answer = Promise.withResolvers<Response>()
    serveApi(({ url }) => (url.pathname.endsWith("/view") ? answer.promise : undefined))
    const queryClient = seeded()
    const [search, setSearch] = createSignal<BoardSearch>({})
    const { data, screen } = mount(queryClient, search)
    setSearch({ text: "retry" } as BoardSearch)
    expect(data().view.isPlaceholderData).toBe(true)
    expect(data().lanes()[todo]).toEqual([taskId("a"), taskId("b")])
    expect(screen.getByText("board")).toBeTruthy()
    const filtered = boardView()
    answer.resolve(
      Response.json({
        ...filtered,
        columns: filtered.columns.map((column) =>
          column.id === todo
            ? { ...column, tasks: [card("b", todo, "b")], taskCount: 1, nextCursor: null }
            : column,
        ),
      }),
    )
    await Bun.sleep(20)
    expect(data().view.isPlaceholderData).toBe(false)
    expect(data().lanes()[todo]).toEqual([taskId("b")])
  })

  test("while the board first loads, the page shows its loading state, then the board", async () => {
    const answer = Promise.withResolvers<Response>()
    serveApi(({ url }) => (url.pathname.endsWith("/view") ? answer.promise : undefined))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(keys.members, [])
    queryClient.setQueryData(keys.labels(projectId), [])
    const { screen } = mount(queryClient)
    expect(screen.getByText("loading")).toBeTruthy()
    answer.resolve(Response.json(boardView()))
    await Bun.sleep(20)
    expect(screen.getByText("board")).toBeTruthy()
    expect(screen.queryByText("loading")).toBeNull()
  })
})
