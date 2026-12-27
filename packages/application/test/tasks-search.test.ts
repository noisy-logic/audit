import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { loadBoard } from "@audit/application/projects/board-read"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { boardView, listTasks } from "@audit/application/tasks/queries"
import type { BoardId, ColumnId, ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let projectId: ProjectId
let boardId: BoardId
const numbers = new Map<string, number>()

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ name: "Searching", visibility: "workspace" }))
  projectId = project.id as ProjectId
  boardId = (await runAs(database, owner.actor)(defaultBoardId(projectId)))!
  const board = await runAs(database, owner.actor)(loadBoard(boardId))
  const columnId = board.columns[0]!.id as ColumnId
  for (const title of [
    "Billing export for EU",
    "Export the billing report",
    "Fix retry policy",
    "Plan the offsite",
  ]) {
    const created = await runAs(
      database,
      owner.actor,
    )(createTask.execute({ boardId, columnId, title }))
    numbers.set(title, created.number)
  }
})

afterAll(() => database.drop())

/** The titles the board shows for `text`. */
const found = async (text: string) => {
  const view = await runAs(database, owner.actor)(boardView(boardId, { text }))
  return view.columns.flatMap((column) => column.tasks.map((task) => task.title)).toSorted()
}

describe("the board's search", () => {
  test("finds every word, in any order and apart", async () => {
    expect(await found("billing EU")).toEqual(["Billing export for EU"])
    expect(await found("export billing")).toEqual([
      "Billing export for EU",
      "Export the billing report",
    ])
    expect(await found("  billing   export  for EU ")).toEqual(["Billing export for EU"])
    expect(await found("billing offsite")).toEqual([])
  })

  test("finds a task by its number, with or without #, alone or beside words", async () => {
    const number = numbers.get("Fix retry policy")!
    expect(await found(`#${number}`)).toEqual(["Fix retry policy"])
    expect(await found(String(number))).toEqual(["Fix retry policy"])
    expect(await found(`retry #${number}`)).toEqual(["Fix retry policy"])
    expect(await found(`offsite #${number}`)).toEqual([])
  })

  test("the task list searches the same way", async () => {
    const page = await runAs(database, owner.actor)(listTasks(projectId, { text: "policy fix" }))
    expect(page.groups.flatMap((group) => group.tasks.map((task) => task.title))).toEqual([
      "Fix retry policy",
    ])
  })
})
