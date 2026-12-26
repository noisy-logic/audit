import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createLabel, createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { boardPage } from "@audit/application/tasks/queries"
import type { BoardId, ProjectId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Exit, Option } from "effect"

let database: TestDatabase
let owner: Person
let member: Person
let projectId: ProjectId
let boardId: BoardId

const failureTag = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? Cause.findErrorOption(exit.cause).pipe(
        Option.map((error) =>
          typeof error === "object" && error !== null && "_tag" in error
            ? String(error._tag)
            : "unknown",
        ),
        Option.getOrElse(() => "defect"),
      )
    : "success"

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Mia", "member")
  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "OPEN", name: "Open", visibility: "workspace" }))
  projectId = project.id as ProjectId
  boardId = (await runAs(database, owner.actor)(defaultBoardId(projectId)))!
  await runAs(
    database,
    owner.actor,
  )(createLabel.execute({ projectId, name: "Bug", color: "#d33a2c" }))
  await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "HUSH", name: "Hush", visibility: "restricted" }))
})

afterAll(() => database.drop())

describe("the board page by project key", () => {
  test("answers the project's default board, its labels and saved filters", async () => {
    const page = await runAs(database, member.actor)(boardPage("OPEN", {}))
    expect(page.projectId).toBe(projectId)
    expect(page.view?.boardId).toBe(boardId)
    expect(page.labels.map((label) => label.name)).toEqual(["Bug"])
    expect(page.savedFilters).toEqual([])
  })

  test("does not find a project the caller cannot see, nor a key that names none", async () => {
    expect(failureTag(await exitAs(database, member.actor)(boardPage("HUSH", {})))).toBe("NotFound")
    expect(failureTag(await exitAs(database, member.actor)(boardPage("NONE", {})))).toBe("NotFound")
  })
})
