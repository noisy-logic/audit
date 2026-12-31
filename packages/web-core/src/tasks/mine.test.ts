import { expect, test } from "bun:test"
import type { BoardId, ColumnId, ProjectId, TaskId, UserId } from "@audit/domain/ids"
import type { MyTasksView, TaskCard, TaskListResult } from "@audit/domain/tasks/schema"
import type { InfiniteData } from "@tanstack/query-core"
import {
  ANYONE,
  applyListRow,
  applyMyTaskState,
  myTasksFilterOf,
  validateMyTasksSearch,
} from "./mine.ts"

const card = (id: string, extra: Partial<TaskCard> = {}): TaskCard => ({
  id: id as TaskId,
  number: 1,
  ref: "engineering#1",
  projectId: "p" as ProjectId,
  projectSlug: "engineering" as TaskCard["projectSlug"],
  boardId: "b" as BoardId,
  columnId: "c" as ColumnId,
  columnCategory: "todo",
  title: id,
  priority: "none",
  position: "a0",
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
  ...extra,
})

const day = (n: number) => new Date(Date.UTC(2027, 0, n))

const view = (todo: ReadonlyArray<TaskCard>, nextCursor: string | null = null): MyTasksView => ({
  categories: [
    {
      category: "todo",
      taskCount: todo.length + (nextCursor === null ? 0 : 5),
      tasks: todo,
      nextCursor,
    },
    { category: "in_progress", taskCount: 0, tasks: [], nextCursor: null },
  ],
  targets: [],
})

test("a changed task moves to its category in due order; counts follow the server", () => {
  const a = card("a", { dueAt: day(1) })
  const b = card("b", { dueAt: day(3) })
  const before = view([a, b])
  const moved = card("b", { columnCategory: "in_progress", version: 2 })
  const after = applyMyTaskState(before, "b", moved, [
    { category: "todo", taskCount: 1 },
    { category: "in_progress", taskCount: 1 },
  ])
  expect(after.categories[0]!.tasks.map((task): string => task.id)).toEqual(["a"])
  expect(after.categories[1]!.tasks).toEqual([moved])
  expect(after.categories.map((entry) => entry.taskCount)).toEqual([1, 1])

  // Same due date: the more urgent first.
  const urgent = card("u", { dueAt: day(1), priority: "urgent" })
  const placed = applyMyTaskState(before, "u", urgent, [{ category: "todo", taskCount: 3 }])
  expect(placed.categories[0]!.tasks.map((task): string => task.id)).toEqual(["u", "a", "b"])
  // An untouched category keeps its object.
  expect(placed.categories[1]).toBe(before.categories[1]!)
})

test("a card past the loaded ones waits for its page; one no longer matching leaves", () => {
  const a = card("a", { dueAt: day(1) })
  const before = view([a], "next")
  const late = applyMyTaskState(before, "z", card("z", { dueAt: day(9) }), [
    { category: "todo", taskCount: 7 },
  ])
  expect(late.categories[0]!.tasks.map((task): string => task.id)).toEqual(["a"])
  expect(late.categories[0]!.taskCount).toBe(7)
  const gone = applyMyTaskState(before, "a", null, [{ category: "todo", taskCount: 5 }])
  expect(gone.categories[0]!.tasks).toEqual([])
  // An answer older than the card held changes nothing.
  expect(applyMyTaskState(before, "a", card("a", { version: 0 }), [])).toBe(before)
})

const pages = (
  ...groups: ReadonlyArray<{ tasks: ReadonlyArray<TaskCard>; next: string | null }>
): InfiniteData<TaskListResult> => ({
  pages: groups.map((group) => ({
    groups: [{ key: "all", label: "", tasks: group.tasks }],
    nextCursor: group.next,
    total: 9,
  })),
  pageParams: groups.map(() => null),
})

test("a list row is patched in place, moved where it now sorts, or dropped", () => {
  const order = { sort: "number", dir: "asc" } as const
  const one = card("1", { number: 1 })
  const two = card("2", { number: 2 })
  const five = card("5", { number: 5 })
  const data = pages({ tasks: [one, two], next: "c" }, { tasks: [five], next: null })
  const renamed = applyListRow(data, "2", { ...two, title: "new", version: 2 }, 9, order)
  expect(renamed.pages[0]!.groups[0]!.tasks[1]!.title).toBe("new")
  // Its sort value changed: now after the five.
  const later = applyListRow(data, "1", { ...one, number: 7, version: 2 }, 9, order)
  expect(later.pages.map((page) => page.groups[0]!.tasks.map((task): string => task.id))).toEqual([
    ["2"],
    ["5", "1"],
  ])
  const dropped = applyListRow(data, "5", null, 8, order)
  expect(dropped.pages[1]!.groups[0]!.tasks).toEqual([])
  expect(dropped.pages.every((page) => page.total === 8)).toBe(true)
})

test("in the board's order a row moved to another column goes among that column's rows", () => {
  const order = { sort: "position", dir: "asc" } as const
  const todo = (id: string, position: string) =>
    card(id, { columnId: "todo" as ColumnId, position })
  const done = (id: string, position: string) =>
    card(id, { columnId: "done" as ColumnId, position })
  const data = pages({ tasks: [todo("a", "a0"), todo("b", "a2"), done("c", "a1")], next: null })
  // First in its new column, yet after every row of the column before it.
  const moved = applyListRow(data, "a", { ...done("a", "a0"), version: 2 }, 9, order)
  expect(moved.pages[0]!.groups[0]!.tasks.map((task): string => task.id)).toEqual(["b", "a", "c"])
  const back = applyListRow(data, "c", { ...todo("c", "a1"), version: 2 }, 9, order)
  expect(back.pages[0]!.groups[0]!.tasks.map((task): string => task.id)).toEqual(["a", "c", "b"])
})

test("My tasks' address: mine by default, anyone on request, a bad value dropped", () => {
  const me = "11111111-1111-4111-8111-111111111111" as UserId
  expect(myTasksFilterOf(validateMyTasksSearch({}), me)).toEqual({ assigneeId: me })
  const anyone = validateMyTasksSearch({ assigneeId: ANYONE, priority: "zzz", layout: "list" })
  expect(anyone).toEqual({ assigneeId: ANYONE, layout: "list" })
  expect(myTasksFilterOf(anyone, me)).toEqual({})
  expect(validateMyTasksSearch({ task: "not-an-id", projectId: "x" })).toEqual({})
})
