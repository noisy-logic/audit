import "../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import type { BoardId, ColumnId, EntityId, ProjectId, TaskId } from "@audit/domain/ids"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import { appendColumnPage } from "./view.ts"
import { patchBoardView } from "../tasks/realtime.ts"
import {
  dropPosition,
  keyboardTarget,
  laneOf,
  lanesOf,
  optimisticMove,
  placeCard,
  validateBoardSearch,
} from "./model.ts"

const todo = "col-todo" as ColumnId
const doing = "col-doing" as ColumnId

const card = (id: string, columnId: ColumnId, position: string): TaskCard => ({
  id: id as TaskId,
  number: Number.parseInt(id, 36),
  ref: `ops#${Number.parseInt(id, 36)}`,
  projectId: "project-1" as ProjectId,
  projectSlug: "ops",
  boardId: "board-1" as BoardId,
  columnId,
  columnCategory: columnId === todo ? "todo" : "in_progress",
  title: `Task ${id}`,
  priority: "none",
  position,
  assignees: [],
  labels: [],
  tags: [],
  parentId: null,
  parentNumber: null,
  startAt: null,
  dueAt: null,
  estimate: null,
  completedAt: null,
  subtaskCount: 0,
  subtasksDone: 0,
  commentCount: 0,
  version: 1,
  updatedAt: new Date(0),
  canDelete: true,
})

/** "To do" shows a and b of its four cards; "Doing" shows c, its only card. */
const view = (): BoardView => ({
  boardId: "board-1" as BoardId,
  columns: [
    {
      id: todo,
      name: "To do",
      category: "todo",
      position: "a",
      wipLimit: 3,
      overWipLimit: true,
      taskCount: 4,
      tasks: [card("a", todo, "a"), card("b", todo, "b")],
      nextCursor: "cursor-1",
    },
    {
      id: doing,
      name: "Doing",
      category: "in_progress",
      position: "b",
      wipLimit: null,
      overWipLimit: false,
      taskCount: 1,
      tasks: [card("c", doing, "c")],
      nextCursor: null,
    },
  ],
})

/** Every shown card id, and each column's count. */
const shape = (board: BoardView) => ({
  ids: board.columns.flatMap((column) => column.tasks.map((task): string => task.id)),
  counts: board.columns.map((column) => column.taskCount),
})

describe("board view cache", () => {
  test("a quick edit replaces the card without counting it again", () => {
    const edited = placeCard(view(), { ...card("a", todo, "a"), title: "Renamed" })
    expect(shape(edited)).toEqual({ ids: ["a", "b", "c"], counts: [4, 1] })
    expect(edited.columns[0]!.tasks[0]!.title).toBe("Renamed")
  })

  test("a move counts the card once, through the optimistic step and the server reply", () => {
    const request = {
      taskId: "a" as TaskId,
      columnId: doing,
      afterTaskId: "c" as TaskId,
      position: "d",
      version: 1,
      columnCategory: "in_progress" as const,
    }
    const optimistic = optimisticMove(view(), request).view
    const confirmed = placeCard(optimistic, { ...card("a", doing, "d"), version: 2 })
    expect(shape(confirmed)).toEqual({ ids: ["b", "c", "a"], counts: [3, 2] })
    expect(confirmed.columns[0]!.overWipLimit).toBe(false)
  })

  test("the realtime echo of a move the client already applied changes no count", () => {
    const moved = placeCard(view(), card("a", doing, "d"))
    const echoed = patchBoardView(moved, {
      _tag: "TaskChanged",
      kind: "moved",
      entityId: "a" as EntityId,
      projectId: "project-1" as ProjectId,
      actorId: null,
      version: 2,
      boardId: "board-1" as BoardId,
      columnId: doing,
      columnCategory: "in_progress",
      position: "d",
      number: 10,
    })
    expect(echoed === undefined ? undefined : shape(echoed)).toEqual({
      ids: ["b", "c", "a"],
      counts: [3, 2],
    })
  })
  test("a move leaves the columns it does not touch as they were, and their order is not worked out again", () => {
    const before = view()
    const third = {
      ...before.columns[1]!,
      id: "col-done" as ColumnId,
      tasks: [card("x", "col-done" as ColumnId, "x")],
    }
    const board = { ...before, columns: [...before.columns, third] }
    const lane = laneOf(third.tasks)
    const moved = placeCard(board, card("a", doing, "d"))
    expect(moved.columns[2]).toBe(third)
    expect(laneOf(moved.columns[2]!.tasks)).toBe(lane)
    expect(lanesOf(moved)).toEqual({ [todo]: ["b"], [doing]: ["c", "a"], "col-done": ["x"] })
  })

  test("a card lands after the cards of its position, as a full sort would put it", () => {
    const tied = placeCard(view(), card("a", doing, "c"))
    expect(tied.columns[1]!.tasks.map((task): string => task.id)).toEqual(["c", "a"])
    const first = placeCard(view(), card("b", doing, "0"))
    expect(first.columns[1]!.tasks.map((task): string => task.id)).toEqual(["b", "c"])
  })

  test("a card the view does not show is left to its page instead of being added", () => {
    const unloaded = placeCard(view(), card("z", todo, "z"))
    expect(shape(unloaded)).toEqual(shape(view()))
  })

  test("loading more never repeats a card already shown, in this column or another", () => {
    // "a" moved to Doing after the first page loaded; "b" was already shown in To do.
    const moved = placeCard(view(), card("a", doing, "d"))
    const page = {
      tasks: [card("a", todo, "a"), card("b", todo, "b"), card("x", todo, "x")],
      nextCursor: null,
    }
    const loaded = appendColumnPage(moved, todo, page)
    expect(shape(loaded)).toEqual({ ids: ["b", "x", "c", "a"], counts: [3, 2] })
    expect(loaded.columns[0]!.nextCursor).toBeNull()
  })
})

describe("keyboard drag", () => {
  const lanes = { todo: ["a", "b"], doing: ["c"], done: [] }
  const drop = (column: string) => `column:${column}`

  test("Left and Right skip the card's own column, so the first step back is not swallowed", () => {
    const keep = keyboardTarget(lanes, "b", true)
    expect([drop("todo"), "a", "c", drop("doing"), drop("done"), "b"].filter(keep)).toEqual([
      "c",
      drop("doing"),
      drop("done"),
      "b",
    ])
  })

  test("Up and Down stay among the cards of the card's column", () => {
    const keep = keyboardTarget(lanes, "b", false)
    expect([drop("todo"), "a", "c", drop("doing"), "b"].filter(keep)).toEqual(["a", "b"])
  })

  test("each step names a place in the column", () => {
    expect(dropPosition(lanes, "b", "a")).toEqual({ column: "todo", position: 1, total: 2 })
    expect(dropPosition(lanes, "b", "b")).toEqual({ column: "todo", position: 2, total: 2 })
    expect(dropPosition(lanes, "b", drop("todo"))).toEqual({
      column: "todo",
      position: 2,
      total: 2,
    })
  })
})

describe("the board's address", () => {
  test("a filter the server would refuse is dropped and the others stay", () => {
    const label = "01a2b363-73df-7306-9ef0-7300e0b1de6c"
    expect(
      validateBoardSearch({
        priority: "zzz",
        assigneeId: "garbage",
        dueBefore: "x",
        dueAfter: "2026-12-01",
        labelId: label,
        text: "retry",
      }),
    ).toEqual({ dueAfter: "2026-12-01", labelId: label, text: "retry" } as never)
  })
})
