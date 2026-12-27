/**
 * `host.tasks.columns` as core answers it: a board's columns in order with their categories, for
 * a person who may read the board, and `null` for one who may not.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { boardColumnsFor } from "@audit/application/components/services"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import type { ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let ana: Person
let boardId: string

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  ana = await addPerson(database, owner, "Ana", "member")
  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "SEC", name: "Secret", visibility: "restricted" }))
  boardId = (await runAs(database, owner.actor)(defaultBoardId(project.id as ProjectId)))!
})

afterAll(async () => {
  await database?.drop()
})

test("a reader gets the board's columns in order, with their categories", async () => {
  const columns = await runAs(database, owner.actor)(boardColumnsFor(boardId))
  expect(columns).not.toBeNull()
  expect(columns!.length).toBeGreaterThan(1)
  expect(columns!.some((column) => column.category === "done")).toBe(true)
  expect(Object.keys(columns![0]!).toSorted()).toEqual([
    "category",
    "id",
    "name",
    "taskCount",
    "wipLimit",
  ])
})

test("someone who may not read the board, or no board at all, gets null", async () => {
  expect(await runAs(database, ana.actor)(boardColumnsFor(boardId))).toBeNull()
  expect(await runAs(database, owner.actor)(boardColumnsFor("not-an-id"))).toBeNull()
})
