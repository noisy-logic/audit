import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { useQuery } from "@tanstack/react-query"
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Schema } from "effect"
import { useEffect, useState } from "react"
import {
  BoardColumnPage,
  TaskCard,
  type BoardView as BoardViewModel,
} from "@audit/domain/tasks/schema"
import { apiRequests, serveApi } from "@audit/web-core/test/api"
import {
  boardId,
  boardView,
  card,
  doing,
  projectId,
  taskId,
  todo,
} from "@audit/web-core/test/board-fixtures"
import { renderWithProviders } from "../../../test/render.tsx"
import { boardViewQuery, keys } from "@audit/web-core/queries"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { BoardView } = await import("./board-view.tsx")
const { TaskQuickEdit } = await import("./task-quick-edit.tsx")
const { useCreateTask, useLoadMoreColumn, useMoveTask } = await import("./board-mutations.ts")
const { useAnnouncement } = await import("../../lib/announce.ts")
const { applyMessage } = await import("@audit/web-core/realtime/cache")
const { registerBuiltInRealtime } = await import("@audit/web-core/realtime/builtin")
registerBuiltInRealtime()

const encodeCard = Schema.encodeSync(TaskCard)
const encodePage = Schema.encodeSync(BoardColumnPage)

/** A deferred server reply, so a test can look at the board while a request is in flight. */
const deferred = () => Promise.withResolvers<Response>()

/**
 * The board screen's data flow: the cached view, the move and load-more mutations, and the
 * keyboard "move" dialog for `moving`, rendered with the real board components.
 */
function Board({ moving }: { readonly moving?: string }) {
  const view = useQuery(boardViewQuery(boardId, {}))
  const move = useMoveTask(boardId)
  const loadMore = useLoadMoreColumn(boardId, {})
  const [movingId, setMovingId] = useState(moving === undefined ? null : taskId(moving))
  const board = view.data
  if (board === undefined) return null
  const movingCard = board.columns
    .flatMap((column) => column.tasks)
    .find((task) => task.id === movingId)
  return (
    <>
      <BoardView
        view={board}
        labels={new Map()}
        members={new Map()}
        selected={new Set()}
        reduced
        onToggle={() => {}}
        onOpen={() => {}}
        onFocus={() => {}}
        onMove={(request) => move.mutate(request)}
        onQuickAdd={() => {}}
        onLoadMore={(columnId) => {
          const column = board.columns.find((candidate) => candidate.id === columnId)
          if (column?.nextCursor)
            loadMore.mutate({ columnId: column.id, cursor: column.nextCursor })
        }}
        loadingColumnId={loadMore.isPending ? (loadMore.variables?.columnId ?? null) : null}
      />
      {movingCard === undefined ? null : (
        <TaskQuickEdit
          boardId={boardId}
          mode="move"
          card={movingCard}
          view={board}
          labels={[]}
          members={[]}
          onClose={() => setMovingId(null)}
        />
      )}
    </>
  )
}

const renderBoard = (
  props: { readonly moving?: string } = {},
  view: BoardViewModel = boardView(),
) =>
  renderWithProviders(<Board {...props} />, {
    seed: (queryClient) => {
      // The seeded view stays fresh: only mutations, realtime and load-more change it.
      queryClient.setQueryDefaults(["board"], { staleTime: Number.POSITIVE_INFINITY })
      queryClient.setQueryData(keys.boardView(boardId, {}), view)
    },
  })

const page = () => within(document.body)
/**
 * A column, by the name it is labelled with. Plain selectors here: role queries over the whole board
 * are slow enough in happy-dom to starve `waitFor`.
 */
const section = (name: string) => {
  const found = document.querySelector<HTMLElement>(`section[aria-label="${name}"]`)
  if (found === null) throw new Error(`No column named ${name}`)
  return found
}
const column = (name: string) => within(section(name))
/** The card titles a column shows, top to bottom. */
const titles = (name: string) =>
  [...section(name).querySelectorAll("[data-card-title]")].map((title) => title.textContent)
/** The count shown in a column header, e.g. `4/3` with a WIP limit of 3. */
const count = (name: string) => section(name).querySelector("header span")?.textContent
beforeEach(() => serveApi(() => undefined))
afterEach(cleanup)

describe("board columns", () => {
  test("each column counts every matching card, loaded or not, against its WIP limit", async () => {
    await renderBoard()
    expect(count("To do")).toBe("4/3")
    expect(count("Doing")).toBe("1")
    expect(count("Done")).toBe("0")
    expect(column("To do").getByText("Over WIP limit")).toBeTruthy()
    expect(column("Doing").queryByText("Over WIP limit")).toBeNull()
  })

  test("only a column with more cards than it shows offers to load more", async () => {
    await renderBoard()
    expect(column("To do").getByRole("button", { name: "Load more tasks" })).toBeTruthy()
    expect(column("Doing").queryByRole("button", { name: "Load more tasks" })).toBeNull()
  })
})

describe("loading more cards", () => {
  test("the next page is appended in position order and the button goes once the column is complete", async () => {
    const reply = deferred()
    serveApi(({ url }) =>
      url.pathname === `/api/boards/${boardId}/columns/${todo}/tasks` ? reply.promise : undefined,
    )
    await renderBoard()

    fireEvent.click(column("To do").getByRole("button", { name: "Load more tasks" }))
    const loading = await column("To do").findByRole("button", { name: "Loading…" })
    expect(loading.hasAttribute("disabled")).toBe(true)
    expect(
      apiRequests
        .find((request) => request.url.pathname.includes("/columns/"))
        ?.url.searchParams.get("cursor"),
    ).toBe("todo-page-2")

    reply.resolve(
      Response.json(
        encodePage({ tasks: [card("x", todo, "aa"), card("y", todo, "c")], nextCursor: null }),
      ),
    )
    await waitFor(() => expect(titles("To do")).toEqual(["Task a", "Task x", "Task b", "Task y"]))
    expect(column("To do").queryByRole("button", { name: /Load more|Loading/ })).toBeNull()
    expect(count("To do")).toBe("4/3")
  })

  test("a card already shown elsewhere is not repeated when its old page arrives", async () => {
    serveApi(({ url }) =>
      url.pathname.endsWith(`/columns/${todo}/tasks`)
        ? Response.json(encodePage({ tasks: [card("c", todo, "aa")], nextCursor: null }))
        : undefined,
    )
    await renderBoard()
    fireEvent.click(column("To do").getByRole("button", { name: "Load more tasks" }))
    await waitFor(() => expect(section("To do").textContent).not.toMatch(/Load more|Loading/))
    expect(titles("To do")).toEqual(["Task a", "Task b"])
    expect(titles("Doing")).toEqual(["Task c"])
  })
})

/** Opens the target-column list of the move dialog and picks `name`. */
const pickColumn = async (name: string) => {
  const dialog = await page().findByRole("dialog", { name: "Move OPS-a" })
  await userEvent.click(within(dialog).getByRole("combobox", { name: "Target column" }))
  await userEvent.click(await page().findByRole("option", { name }))
}

/** Requests that would reload the board's view or one of its columns. */
const boardViewRequests = () =>
  apiRequests.filter((request) => request.url.pathname.startsWith(`/api/boards/${boardId}`))

describe("moving a card between columns", () => {
  test("the card moves at once, then the server's copy replaces it", async () => {
    const reply = deferred()
    serveApi(({ method, url }) =>
      method === "POST" && url.pathname === `/api/tasks/${taskId("a")}/move`
        ? reply.promise
        : undefined,
    )
    await renderBoard({ moving: "a" })
    await pickColumn("Doing")

    // Optimistic: moved to the end of Doing before the server answers; counts follow the card.
    await waitFor(() => expect(titles("Doing")).toEqual(["Task c", "Task a"]))
    expect(titles("To do")).toEqual(["Task b"])
    expect(count("To do")).toBe("3/3")
    expect(count("Doing")).toBe("2")
    expect(column("To do").queryByText("Over WIP limit")).toBeNull()
    expect(apiRequests.find((request) => request.method === "POST")?.body).toEqual({
      columnId: doing,
      afterTaskId: taskId("c"),
      version: 1,
    })

    reply.resolve(
      Response.json(encodeCard(card("a", doing, "d", { title: "Task a (saved)", version: 2 }))),
    )
    await waitFor(() => expect(titles("Doing")).toEqual(["Task c", "Task a (saved)"]))
    expect(count("Doing")).toBe("2")
    expect(count("To do")).toBe("3/3")
  })

  test("a rejected move puts the card back and refetches the board", async () => {
    serveApi(({ method, url }) => {
      if (method === "POST" && url.pathname.endsWith("/move")) {
        return Response.json({ _tag: "Conflict", message: "stale" }, { status: 409 })
      }
      if (url.pathname === `/api/boards/${boardId}/view`) {
        return deferred().promise
      }
      return undefined
    })
    await renderBoard({ moving: "a" })
    await pickColumn("Doing")

    await waitFor(() =>
      expect(
        apiRequests.some((request) => request.url.pathname === `/api/boards/${boardId}/view`),
      ).toBe(true),
    )
    expect(titles("To do")).toEqual(["Task a", "Task b"])
    expect(titles("Doing")).toEqual(["Task c"])
    expect(count("To do")).toBe("4/3")
    expect(count("Doing")).toBe("1")
  })
})

describe("realtime updates on the board", () => {
  test("someone else's move shows up without a refetch", async () => {
    const { queryClient } = await renderBoard()
    act(() =>
      applyMessage(queryClient, {
        _tag: "Event",
        seq: 1,
        event: {
          _tag: "TaskChanged",
          kind: "moved",
          entityId: taskId("b"),
          projectId,
          actorId: null,
          version: 2,
          boardId,
          columnId: doing,
          columnCategory: "in_progress",
          position: "a",
          key: "OPS-b",
        },
      }),
    )
    await waitFor(() => expect(titles("Doing")).toEqual(["Task b", "Task c"]))
    expect(titles("To do")).toEqual(["Task a"])
    expect(count("To do")).toBe("3/3")
    expect(count("Doing")).toBe("2")
    expect(boardViewRequests()).toEqual([])
  })

  test("a card deleted elsewhere disappears and its column count drops", async () => {
    const { queryClient } = await renderBoard()
    act(() =>
      applyMessage(queryClient, {
        _tag: "Event",
        seq: 1,
        event: {
          _tag: "TaskChanged",
          kind: "deleted",
          entityId: taskId("c"),
          projectId,
          actorId: null,
          version: 2,
          boardId,
          key: "OPS-c",
        },
      }),
    )
    await waitFor(() => expect(titles("Doing")).toEqual([]))
    expect(count("Doing")).toBe("0")
    expect(boardViewRequests()).toEqual([])
  })
})

describe("a long column and the focused card", () => {
  /** "To do" with `names` as its cards, in that order: over 80, so it renders only what is in view. */
  const longView = (names: ReadonlyArray<string>): BoardViewModel => {
    const view = boardView()
    const [first, ...rest] = view.columns
    if (first === undefined) throw new Error("no column")
    const tasks = names.map((name, index) => card(name, todo, `a${String(index).padStart(3, "0")}`))
    return {
      ...view,
      columns: [
        { ...first, wipLimit: null, taskCount: tasks.length, tasks, nextCursor: null },
        ...rest,
      ],
    }
  }
  const names = Array.from({ length: 100 }, (_, index) => `n${index}`)

  interface ColumnProps {
    readonly view: BoardViewModel
    readonly focusedId: string | null
  }
  let show: (props: ColumnProps) => void = () => {}
  const Column = (initial: ColumnProps) => {
    const [{ view, focusedId }, setProps] = useState(initial)
    useEffect(() => {
      show = (props) => act(() => setProps(props))
    })
    return (
      <BoardView
        view={view}
        labels={new Map()}
        members={new Map()}
        selected={new Set()}
        reduced
        focusedId={focusedId}
        onToggle={() => {}}
        onOpen={() => {}}
        onFocus={() => {}}
        onMove={() => {}}
        onQuickAdd={() => {}}
        onLoadMore={() => {}}
        loadingColumnId={null}
      />
    )
  }

  test("scrolls when focus moves to another card, not when cards above the focused one change", async () => {
    const scrolls: unknown[] = []
    const original = HTMLElement.prototype.scrollTo
    HTMLElement.prototype.scrollTo = function (this: HTMLElement, ...args: unknown[]) {
      scrolls.push(args[0])
    } as typeof HTMLElement.prototype.scrollTo
    try {
      const focused = taskId("n60")
      await renderWithProviders(<Column view={longView(names)} focusedId={null} />)
      // A keyboard step focuses a card far down: the column scrolls to it.
      show({ view: longView(names), focusedId: focused })
      await waitFor(() => expect(scrolls.length).toBeGreaterThan(0))
      // Meanwhile someone adds cards at the top, shifting the focused card's place.
      await new Promise((resolve) => setTimeout(resolve, 50))
      scrolls.length = 0
      show({ view: longView(["new1", "new2", ...names]), focusedId: focused })
      show({ view: longView(["new1", ...names]), focusedId: focused })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(scrolls).toEqual([])
      // The next step scrolls again.
      show({ view: longView(["new1", ...names]), focusedId: taskId("n61") })
      await waitFor(() => expect(scrolls.length).toBeGreaterThan(0))
    } finally {
      HTMLElement.prototype.scrollTo = original
    }
  })

  test("the board keeps its tab stop when that card is scrolled out of view", async () => {
    // A column tall enough for a few cards: the virtual list renders only those.
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 400,
    })
    try {
      const view = await renderWithProviders(<Column view={longView(names)} focusedId={null} />)
      const stop = () =>
        [...view.container.querySelectorAll('[data-card-title][tabindex="0"]')].map((title) =>
          title.closest("[data-card-id]")?.getAttribute("data-card-id"),
        )
      // The first card is the tab stop. The reader scrolls the column to its end.
      await waitFor(() => expect(stop()).toEqual([taskId("n0")]))
      const list = view.getByRole("region", { name: "To do" }).querySelector(".overflow-y-auto")
      if (!(list instanceof HTMLElement)) throw new Error("no card list")
      list.scrollTop = 100_000
      fireEvent.scroll(list)
      await waitFor(() =>
        expect(view.container.querySelector(`[data-card-id="${taskId("n99")}"]`)).not.toBeNull(),
      )
      expect(stop()).toEqual([taskId("n0")])
    } finally {
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight
    }
  })
})

describe("adding a task", () => {
  test("says which task was added, since focus stays in the quick-add field", async () => {
    serveApi(({ method, url }) =>
      method === "POST" && url.pathname === `/api/boards/${boardId}/tasks`
        ? Response.json(encodeCard(card("new", todo, "z", { key: "OPS-9", title: "Ship it" })))
        : undefined,
    )
    const Add = () => {
      const create = useCreateTask(boardId)
      return (
        <>
          <output data-testid="spoken">{useAnnouncement().text}</output>
          <button type="button" onClick={() => create.mutate({ title: "Ship it", columnId: todo })}>
            Add
          </button>
        </>
      )
    }
    await renderWithProviders(<Add />)
    fireEvent.click(within(document.body).getByRole("button", { name: "Add" }))
    await waitFor(() =>
      expect(within(document.body).getByTestId("spoken").textContent).toBe("Added OPS-9: Ship it"),
    )
  })
})
