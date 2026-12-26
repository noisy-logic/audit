import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { createDoc, importDoc } from "@audit/application/docs/commands"
import { loadDocState } from "@audit/application/docs/content"
import { createFolder } from "@audit/application/docs/folders"
import { createProject, updateProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createComment, createTask } from "@audit/application/tasks/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, ChannelId, DocId, EntityId, ProjectId, TaskId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { extractLinks } from "@audit/editor/links"
import { markdownToJson } from "@audit/editor/markdown"
import { jsonToText } from "@audit/editor/text"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let ana: Person
let engineering: EntityId
let secret: EntityId
let fix: string
let write: string
let hiddenTask: string
let guidesOnboarding: string
let secretPlan: string
const spaceId = WORKSPACE_SPACE_ID as EntityId

const as = (person: Person) => runAs(database, person.actor)
const newProject = async (name: string, visibility: "workspace" | "restricted") =>
  (await as(owner)(createProject.execute({ name, visibility }))).id as EntityId
const newTask = async (projectId: EntityId, title: string) => {
  const boardId = (await as(owner)(defaultBoardId(projectId as ProjectId))) as BoardId
  return (await as(owner)(createTask.execute({ boardId, title }))).id as string
}
const newDoc = async (parentId: EntityId, title: string) =>
  (await as(owner)(createDoc.execute({ parentId, title }))).id as string

/** `markdown` imported by `person` under `parentId`: its links and its text. */
const imported = async (person: Person, parentId: EntityId, markdown: string) => {
  const doc = await as(person)(importDoc.execute({ parentId, title: "Notes", markdown }))
  const json = (await as(owner)(loadDocState(doc.id as DocId))).content as JsonNode
  return {
    issues: doc.issues,
    links: extractLinks(json).map((link) => [link.targetType, link.targetId, link.title]),
    text: jsonToText(json),
  }
}

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  ana = await addPerson(database, owner, "Ana Souza", "member")
  engineering = await newProject("Engineering", "workspace")
  secret = await newProject("Secret", "restricted")
  fix = await newTask(engineering, "Fix the login")
  write = await newTask(engineering, "Write it down")
  hiddenTask = await newTask(secret, "Layoffs")
  const guides = (await as(owner)(
    createFolder.execute({ parentId: engineering, title: "Guides" }),
  )) as { readonly id: EntityId }
  guidesOnboarding = await newDoc(guides.id, "Onboarding")
  await newDoc(engineering, "Onboarding")
  secretPlan = await newDoc(secret, "Plan")
}, 60_000)

afterAll(() => database.drop())

describe("task refs in running text", () => {
  test("engineering#1 anywhere and #2 inside the project name tasks; the rest is text", async () => {
    const markdown = "Fix engineering#1, #2, #3, nope#1 and owner/repo#1.\n"
    const inside = await imported(owner, engineering, markdown)
    expect(inside.links).toEqual([
      ["task", fix, "engineering#1"],
      ["task", write, "#2"],
    ])
    expect(inside.text).toContain("#3, nope#1 and owner/repo#1.")
    const outside = await imported(owner, spaceId, markdown)
    expect(outside.links).toEqual([["task", fix, "engineering#1"]])
    expect(outside.text).toContain(", #2, #3")
  })

  test("a ref to a project hidden from the writer is text, as one to no project", async () => {
    const forAna = await imported(ana, spaceId, "See secret#1 and nothing#1.\n")
    expect(forAna.links).toEqual([])
    expect(forAna.text).toContain("See secret#1 and nothing#1.")
    const forOwner = await imported(owner, spaceId, "See secret#1.\n")
    expect(forOwner.links).toEqual([["task", hiddenTask, "secret#1"]])
  })
})

describe("[[project#number]]", () => {
  test("is the task when the project is one the writer may see, whatever doc has its name", async () => {
    await newDoc(spaceId, "engineering")
    const notes = await newDoc(spaceId, "Handbook")
    const result = await imported(owner, spaceId, "[[engineering#1|the bug]] [[Handbook#1]]\n")
    expect(result.links).toEqual([
      ["task", fix, "engineering#1"],
      ["doc", notes, "Handbook"],
    ])
  })

  test("names a heading for someone who may not see the project", async () => {
    const forAna = await imported(ana, spaceId, "[[secret#1]]\n")
    expect(forAna.links).toEqual([["doc", null, "secret"]])
    expect(JSON.stringify(forAna)).not.toContain(hiddenTask)
  })
})

describe("[[project/path]]", () => {
  test("the short form at any depth; two that answer ask for the longer path", async () => {
    const result = await imported(
      owner,
      spaceId,
      "[[engineering/Onboarding]] [[engineering/Guides/Onboarding]]\n",
    )
    expect(result.links).toEqual([
      ["doc", null, "engineering/Onboarding"],
      ["doc", guidesOnboarding, "Onboarding"],
    ])
    expect(result.issues).toContainEqual({
      code: "ambiguous_link",
      path: "",
      subject: "engineering/Onboarding",
    })
  })

  test("a doc whose whole title is the path comes first", async () => {
    const whole = await newDoc(spaceId, "engineering/Onboarding")
    const result = await imported(owner, spaceId, "[[engineering/Onboarding]]\n")
    expect(result.links).toEqual([["doc", whole, "engineering/Onboarding"]])
  })

  test("a project hidden from the writer names nothing", async () => {
    const forAna = await imported(ana, spaceId, "[[secret/Plan]]\n")
    expect(forAna.links).toEqual([["doc", null, "secret/Plan"]])
    const forOwner = await imported(owner, spaceId, "[[secret/Plan]]\n")
    expect(forOwner.links).toEqual([["doc", secretPlan, "Plan"]])
  })

  test("a renamed project's old slug still leads to it", async () => {
    await as(owner)(
      updateProject.execute({ projectId: engineering as ProjectId, name: "Platform" }),
    )
    const result = await imported(
      owner,
      spaceId,
      "engineering#1 [[engineering/Guides/Onboarding]]\n",
    )
    expect(result.links).toEqual([
      ["task", fix, "engineering#1"],
      ["doc", guidesOnboarding, "Onboarding"],
    ])
    expect((await imported(owner, spaceId, "platform#1\n")).links).toEqual([
      ["task", fix, "platform#1"],
    ])
  })
})

describe("refs in comments and chat", () => {
  test("#2 in a task's comment and in the project's channel names the project's task", async () => {
    const comment = await as(owner)(
      createComment.execute({ taskId: fix as TaskId, body: markdownToJson("After #2.") as never }),
    )
    const [stored] = await database.superuser`select body from comments where id = ${comment.id}`
    expect(extractLinks(stored.body).map((link) => [link.targetType, link.targetId])).toEqual([
      ["task", write],
    ])
    const [channel] = await database.superuser`
      select id from channels where project_id = ${engineering}`
    const message = await as(owner)(
      chat.postMessage.execute({
        channelId: channel.id as ChannelId,
        body: markdownToJson("Done with #2 and engineering#1, not #9.") as never,
      }),
    )
    const [posted] = await database.superuser`select body from messages where id = ${message.id}`
    expect(extractLinks(posted.body).map((link) => link.targetId)).toEqual([write, fix])
    expect(JSON.stringify(posted.body)).toContain(", not #9.")
  })
})
