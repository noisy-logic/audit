import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createChannel, updateChannel } from "@audit/application/chat/commands"
import { sidebar as channelSidebar } from "@audit/application/chat/queries"
import {
  archiveProject,
  createLabel,
  createProject,
  deleteLabel,
  deleteProject,
  restoreProject,
  updateLabel,
  updateProject,
} from "@audit/application/projects/commands"
import { sidebarProjects } from "@audit/application/projects/queries"
import { defaultBoardId, projectSummary } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { boardPage, listTasks } from "@audit/application/tasks/queries"
import type { BoardId, ChannelId, ProjectId, TaskId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Exit, Option } from "effect"

let database: TestDatabase
let owner: Person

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
})

afterAll(() => database.drop())

describe("project soft delete and restore", () => {
  test("delete needs the typed name to match", async () => {
    const project = await runAs(database, owner.actor)(createProject.execute({ name: "Lifecycle" }))
    const exit = await exitAs(
      database,
      owner.actor,
    )(deleteProject.execute({ projectId: project.id as ProjectId, confirm: "WRONG" }))
    expect(failureTag(exit)).toBe("ValidationError")
  })

  test("a deleted project's tasks are hidden, and admin restore brings them back", async () => {
    const project = await runAs(database, owner.actor)(createProject.execute({ name: "Gone" }))
    const projectId = project.id as ProjectId
    const boardId = (await runAs(database, owner.actor)(defaultBoardId(projectId))) as BoardId
    const task = await runAs(database, owner.actor)(createTask.execute({ boardId, title: "Kept" }))

    await runAs(database, owner.actor)(deleteProject.execute({ projectId, confirm: "Gone" }))

    const sidebar = await runAs(database, owner.actor)(sidebarProjects())
    expect(sidebar.map((item) => item.id)).not.toContain(projectId)
    const hidden = await exitAs(database, owner.actor)(listTasks(projectId, {}))
    expect(failureTag(hidden)).toBe("NotFound")

    await runAs(database, owner.actor)(restoreProject.execute({ projectId }))

    const restored = await runAs(database, owner.actor)(sidebarProjects())
    expect(restored.map((item) => item.id)).toContain(projectId)
    const board = await runAs(database, owner.actor)(listTasks(projectId, {}))
    const titles = board.groups.flatMap((group) => group.tasks.map((item) => item.id))
    expect(titles).toContain(task.id as TaskId)
  })
})

describe("labels", () => {
  test("renaming a label to a name the project already uses fails with Conflict", async () => {
    const project = await runAs(database, owner.actor)(createProject.execute({ name: "Labels" }))
    const projectId = project.id as ProjectId
    await runAs(
      database,
      owner.actor,
    )(createLabel.execute({ projectId, name: "Bug", color: "#ff0000" }))
    const feature = await runAs(
      database,
      owner.actor,
    )(createLabel.execute({ projectId, name: "Feature", color: "#00ff00" }))
    const exit = await exitAs(
      database,
      owner.actor,
    )(updateLabel.execute({ labelId: feature.id, name: "Bug" }))
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "Conflict",
      message: "A label with this name already exists",
    })
  })

  test("a label of an archived project cannot be deleted", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ name: "Archived labels" }))
    const projectId = project.id as ProjectId
    const label = await runAs(
      database,
      owner.actor,
    )(createLabel.execute({ projectId, name: "Kept", color: "#0000ff" }))
    await runAs(database, owner.actor)(archiveProject.execute({ projectId }))
    const exit = await exitAs(database, owner.actor)(deleteLabel.execute({ labelId: label.id }))
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
      _tag: "Forbidden",
      message: "This project is archived",
    })
  })
})

describe("project addresses", () => {
  const create = (name: string, visibility: "workspace" | "restricted" = "workspace") =>
    runAs(database, owner.actor)(createProject.execute({ name, visibility }))
  const rename = (projectId: string, name: string) =>
    runAs(database, owner.actor)(updateProject.execute({ projectId: projectId as ProjectId, name }))
  const channelOf = async (person: Person, projectId: string) =>
    (await runAs(database, person.actor)(channelSidebar(person.userId))).find(
      (channel) => channel.projectId === projectId,
    )

  test("a project is addressed by its name; the same name takes the next number", async () => {
    expect((await create("São Paulo")).slug).toBe("sao-paulo")
    const first = await create("Twins")
    const second = await create("Twins")
    expect([first.slug, second.slug]).toEqual(["twins", "twins-2"])
  })

  test("a deleted project keeps its address while it can be restored", async () => {
    const deleted = await create("Parked")
    await runAs(
      database,
      owner.actor,
    )(deleteProject.execute({ projectId: deleted.id as ProjectId, confirm: "Parked" }))
    expect((await create("Parked")).slug).toBe("parked-2")
    const restored = await runAs(
      database,
      owner.actor,
    )(restoreProject.execute({ projectId: deleted.id as ProjectId }))
    expect(restored.slug).toBe("parked")
  })

  test("a rename moves the address and the old one leads there, until another project takes it", async () => {
    const project = await create("Alpha Team")
    const renamed = await rename(project.id, "Beta Team")
    expect(renamed.slug).toBe("beta-team")
    const viaAlias = await runAs(database, owner.actor)(boardPage("ALPHA-team", {}))
    expect(viaAlias).toMatchObject({ projectId: project.id, slug: "beta-team" })
    const newcomer = await create("Alpha Team")
    expect(newcomer.slug).toBe("alpha-team")
    const now = await runAs(database, owner.actor)(boardPage("alpha-team", {}))
    expect(now.projectId).toBe(newcomer.id)
  })

  test("an old address leads only people who may see the project", async () => {
    const outsider = await addPerson(database, owner, "Outsider Olga", "member")
    const project = await create("Secret Plan", "restricted")
    await rename(project.id, "Quiet Plan")
    for (const address of ["secret-plan", "quiet-plan", "no-such-project"]) {
      const exit = await exitAs(database, outsider.actor)(boardPage(address, {}))
      expect(failureTag(exit)).toBe("NotFound")
    }
  })

  test("the channel follows the slug unless renamed by hand, and gives way to a public channel", async () => {
    await runAs(database, owner.actor)(createChannel.execute({ name: "gamma", kind: "public" }))
    const project = await create("Gamma")
    expect((await channelOf(owner, project.id))?.name).toBe("gamma-2")
    await rename(project.id, "Delta")
    const channel = (await channelOf(owner, project.id))!
    expect(channel.name).toBe("delta")
    await runAs(
      database,
      owner.actor,
    )(updateChannel.execute({ channelId: channel.id as ChannelId, name: "delta-talk" }))
    await rename(project.id, "Epsilon")
    expect((await channelOf(owner, project.id))?.name).toBe("delta-talk")
  })

  test("someone who may only know a project exists gets neither its name nor its slug", async () => {
    const member = await addPerson(database, owner, "Member Mo", "member")
    const project = await create("Confidential Merger", "restricted")
    const listed = await runAs(database, member.actor)(projectSummary(project.id as ProjectId))
    expect(listed).toMatchObject({ metadataOnly: true, name: null, slug: null })
  })
})
