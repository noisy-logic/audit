import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createLabel, createProject } from "@audit/application/projects/commands"
import { projectBoards } from "@audit/application/projects/queries"
import { createTask, moveTask, updateTask } from "@audit/application/tasks/commands"
import { taskDetail } from "@audit/application/tasks/queries"
import type { ColumnId, LabelId, ProjectId, TaskId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let member: Person

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Rita Member", "member")
}, 60_000)

afterAll(() => database.drop())

describe("a task's activity", () => {
  test("says what changed, from what to what, by name", async () => {
    const as = runAs(database, owner.actor)
    const project = await as(createProject.execute({ name: "Activity", visibility: "workspace" }))
    const projectId = project.id as ProjectId
    const [board] = await as(projectBoards(projectId))
    const [first, second] = board!.columns
    const label = await as(createLabel.execute({ projectId, name: "Design", color: "#2563eb" }))
    const parent = await as(createTask.execute({ boardId: board!.id, title: "Launch plan" }))
    const task = await as(createTask.execute({ boardId: board!.id, title: "Draft copy" }))
    const taskId = task.id as TaskId

    await as(
      updateTask.execute({
        taskId,
        priority: "urgent",
        assignees: [member.userId],
        labels: [label.id as LabelId],
        parentId: parent.id as TaskId,
      }),
    )
    await as(moveTask.execute({ taskId, columnId: second!.id as ColumnId }))

    const detail = await runAs(database, member.actor)(taskDetail(taskId))
    const changes = detail.activity.flatMap((entry) => entry.changes ?? [])
    expect(changes).toContainEqual({ field: "status", from: first!.name, to: second!.name })
    expect(changes).toContainEqual({ field: "priority", from: "none", to: "urgent" })
    expect(changes).toContainEqual({ field: "assignees", added: ["Rita Member"], removed: [] })
    expect(changes).toContainEqual({ field: "labels", added: ["Design"], removed: [] })
    expect(changes).toContainEqual({ field: "parent", from: null, to: "Launch plan" })
    // Ids are named, never shown.
    expect(JSON.stringify(changes)).not.toContain(member.userId)
  })
})
