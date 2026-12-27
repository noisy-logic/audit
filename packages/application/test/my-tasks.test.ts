/**
 * My tasks across projects: by category with counts and pages, as a sorted list, one task's state
 * for a live change, and where a card dropped on a category goes. Filters run on the server, and
 * visibility is part of every read: a restricted project's tasks never come back through a filter.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { loadBoard } from "@audit/application/projects/board-read"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import {
  myTaskState,
  myTasksCategory,
  myTasksList,
  myTasksView,
} from "@audit/application/tasks/queries"
import type { BoardId, ColumnId, ProjectId, TaskId, UserId } from "@audit/domain/ids"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { MyTasksFilter, Priority, TaskCard } from "@audit/domain/tasks/schema"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
/** Sees the open project only. */
let mia: Person
let openProject: ProjectId
let openBoard: BoardId
let hiddenProject: ProjectId
let hiddenBoard: BoardId
let columns: Record<ColumnCategory, ColumnId>
const hiddenIds: TaskId[] = []
let oldDoneId: TaskId

const as = (person: Person) => runAs(database, person.actor)
const ids = (cards: ReadonlyArray<TaskCard>) => cards.map((card) => card.id)
const day = (offset: number) => new Date(Date.UTC(2027, 0, 10 + offset, 9))
const cardsOf = (view: { categories: ReadonlyArray<{ tasks: ReadonlyArray<TaskCard> }> }) =>
  view.categories.flatMap((category) => category.tasks)

const RANK: Record<Priority, number> = { none: 0, low: 1, medium: 2, high: 3, urgent: 4 }
/** My tasks' order: due date, none last, then the most urgent first. */
const byDue = (a: TaskCard, b: TaskCard) =>
  (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity) ||
  RANK[b.priority] - RANK[a.priority]

const columnsOf = async (boardId: BoardId) => {
  const board = await as(owner)(loadBoard(boardId))
  const first = {} as Record<ColumnCategory, ColumnId>
  for (const column of board.columns) first[column.category] ??= column.id as ColumnId
  return first
}

const add = async (
  boardId: BoardId,
  columnId: ColumnId,
  title: string,
  extra: { priority?: Priority; dueAt?: Date; assignees?: ReadonlyArray<UserId> } = {},
) =>
  (
    await as(owner)(
      createTask.execute({
        boardId,
        columnId,
        title,
        ...extra,
        ...(extra.assignees === undefined ? {} : { assignees: [...extra.assignees] }),
      }),
    )
  ).id as TaskId

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  mia = await addPerson(database, owner, "Mia", "member")
  openProject = (await as(owner)(createProject.execute({ name: "Open", visibility: "workspace" })))
    .id as ProjectId
  openBoard = (await as(owner)(defaultBoardId(openProject)))!
  hiddenProject = (
    await as(owner)(createProject.execute({ name: "Hidden", visibility: "restricted" }))
  ).id as ProjectId
  hiddenBoard = (await as(owner)(defaultBoardId(hiddenProject)))!
  columns = await columnsOf(openBoard)
  const hiddenColumns = await columnsOf(hiddenBoard)

  const me = [mia.userId as UserId]
  const both = [mia.userId as UserId, owner.userId as UserId]
  await add(openBoard, columns.todo, "Alpha", { priority: "high", dueAt: day(3), assignees: me })
  await add(openBoard, columns.todo, "Bravo", { priority: "low", assignees: me })
  await add(openBoard, columns.todo, "Charlie", {
    priority: "urgent",
    dueAt: day(1),
    assignees: me,
  })
  await add(openBoard, columns.todo, "Delta", { priority: "high", dueAt: day(1), assignees: both })
  await add(openBoard, columns.in_progress, "Echo", { dueAt: day(2), assignees: me })
  await add(openBoard, columns.backlog, "Foxtrot", { priority: "medium", assignees: me })
  await add(openBoard, columns.done, "Golf recent", { assignees: me })
  oldDoneId = await add(openBoard, columns.done, "Hotel long done", { assignees: me })
  await add(openBoard, columns.todo, "Owner only", { assignees: [owner.userId as UserId] })
  await database.superuser`update entities set updated_at = now() - interval '60 days' where id = ${oldDoneId}`
  // The owner's tasks in a project Mia may not see, one of them assigned to her as well.
  for (const title of ["Payroll", "Layoffs"]) {
    hiddenIds.push(
      await add(hiddenBoard, hiddenColumns.todo, title, {
        priority: "urgent",
        assignees: [owner.userId as UserId],
      }),
    )
  }
  await database.superuser`
    insert into task_assignees (task_id, user_id) values (${hiddenIds[0]!}, ${mia.userId})`
})

afterAll(() => database.drop())

describe("My tasks by category", () => {
  test("each category holds the matching tasks by due date then priority, with its count", async () => {
    const view = await as(mia)(myTasksView({ assigneeId: mia.userId as UserId }))
    expect(view.categories.map((category) => category.category)).toEqual([
      "backlog",
      "todo",
      "in_progress",
      "done",
      "canceled",
    ])
    const todo = view.categories.find((category) => category.category === "todo")!
    expect(todo.tasks.map((card) => card.title)).toEqual(["Charlie", "Delta", "Alpha", "Bravo"])
    expect(todo.taskCount).toBe(4)
    expect(todo.tasks).toEqual(todo.tasks.toSorted(byDue))
    // Done long ago is left out; done lately stays.
    const done = view.categories.find((category) => category.category === "done")!
    expect(done.tasks.map((card) => card.title)).toEqual(["Golf recent"])
    expect(done.taskCount).toBe(1)
    expect(ids(cardsOf(view))).not.toContain(oldDoneId)
  })

  test("pages of a category cover each of its tasks once, in order", async () => {
    const whole = await as(mia)(myTasksView({ assigneeId: mia.userId as UserId }))
    const expected = ids(whole.categories.find((category) => category.category === "todo")!.tasks)
    const first = await as(mia)(myTasksView({ assigneeId: mia.userId as UserId, limit: 1 }))
    const head = first.categories.find((category) => category.category === "todo")!
    expect(head.tasks).toHaveLength(1)
    const seen = ids(head.tasks)
    let cursor = head.nextCursor
    for (let guard = 0; cursor !== null && guard < 10; guard += 1) {
      const page = await as(mia)(
        myTasksCategory("todo", { assigneeId: mia.userId as UserId, cursor, limit: 1 }),
      )
      seen.push(...ids(page.tasks))
      cursor = page.nextCursor
    }
    expect(seen).toEqual(expected)
  })

  test("filters apply on the server: priority, no due date, text, project", async () => {
    const mine = { assigneeId: mia.userId as UserId }
    const titles = async (filter: MyTasksFilter) =>
      cardsOf(await as(mia)(myTasksView({ ...mine, ...filter }))).map((card) => card.title)
    expect(await titles({ priority: "high" })).toEqual(["Delta", "Alpha"])
    expect((await titles({ due: "none" })).toSorted()).toEqual(["Bravo", "Foxtrot", "Golf recent"])
    expect(await titles({ text: "echo" })).toEqual(["Echo"])
    expect(await titles({ projectId: hiddenProject })).toEqual([])
  })

  test("a card dropped on a category goes to that category's first column of its board", async () => {
    const view = await as(mia)(myTasksView({ assigneeId: mia.userId as UserId }))
    const targets = view.targets.filter((target) => target.boardId === openBoard)
    expect(Object.fromEntries(targets.map((target) => [target.category, target.columnId]))).toEqual(
      columns,
    )
    // No target on a board Mia may not see.
    expect(view.targets.some((target) => target.boardId === hiddenBoard)).toBe(false)
  })
})

describe("My tasks as a list", () => {
  test("sorted pages with the total under the filters", async () => {
    const first = await as(mia)(
      myTasksList({ assigneeId: mia.userId as UserId, sort: "due", limit: 3 }),
    )
    expect(first.total).toBe(7)
    const cards = first.groups.flatMap((group) => group.tasks)
    expect(cards.map((card) => card.title)).toEqual(["Charlie", "Delta", "Echo"])
    const rest = await as(mia)(
      myTasksList({
        assigneeId: mia.userId as UserId,
        sort: "due",
        limit: 50,
        cursor: first.nextCursor!,
      }),
    )
    expect(rest.nextCursor).toBeNull()
    expect(rest.groups.flatMap((group) => group.tasks)).toHaveLength(4)
  })
})

describe("a restricted project through the assignee filter", () => {
  test("someone else's tasks there never show, nor count", async () => {
    const filter = { assigneeId: owner.userId as UserId }
    const view = await as(mia)(myTasksView(filter))
    expect(cardsOf(view).map((card) => card.title)).toEqual(["Delta", "Owner only"])
    expect(view.categories.reduce((sum, category) => sum + category.taskCount, 0)).toBe(2)
    expect(JSON.stringify(view)).not.toMatch(/payroll|layoffs|hidden/i)
    const list = await as(mia)(myTasksList(filter))
    expect(list.total).toBe(2)
    expect(JSON.stringify(list)).not.toMatch(/payroll|layoffs/i)
    for (const id of hiddenIds) {
      const state = await as(mia)(myTaskState(id, filter))
      expect(state.card).toBeNull()
      expect(state.counts.reduce((sum, row) => sum + row.taskCount, 0)).toBe(2)
    }
  })

  test("her own task there does not show either, while the owner sees it", async () => {
    const mine = cardsOf(await as(mia)(myTasksView({ assigneeId: mia.userId as UserId })))
    expect(ids(mine)).not.toContain(hiddenIds[0])
    const theirs = await as(owner)(myTasksView({ assigneeId: owner.userId as UserId }))
    expect(ids(cardsOf(theirs))).toEqual(expect.arrayContaining(hiddenIds))
  })

  test("without an assignee, everyone's tasks Mia may see", async () => {
    const all = await as(mia)(myTasksList({}))
    expect(all.total).toBe(8)
    expect(JSON.stringify(all)).not.toMatch(/payroll|layoffs/i)
  })
})

describe("one task's state for a live change", () => {
  test("the card under the filters, or null once it no longer matches", async () => {
    const filter = { assigneeId: mia.userId as UserId }
    const view = await as(mia)(myTasksView(filter))
    const alpha = cardsOf(view).find((card) => card.title === "Alpha")!
    const state = await as(mia)(myTaskState(alpha.id, filter))
    expect(state.card?.id).toBe(alpha.id)
    expect(state.counts.find((row) => row.category === "todo")?.taskCount).toBe(4)
    const filtered = await as(mia)(myTaskState(alpha.id, { ...filter, priority: "low" }))
    expect(filtered.card).toBeNull()
  })
})
