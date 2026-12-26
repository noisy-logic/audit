import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { createDoc } from "@audit/application/docs/commands"
import { createDocComment } from "@audit/application/docs/comments"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { backlinks } from "@audit/application/references"
import { reindexSearch } from "@audit/application/search/reindex"
import { createComment, createTask } from "@audit/application/tasks/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, ChannelId, EntityId, MessageId, ProjectId, TaskId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace, system } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let target: EntityId
let channelId: ChannelId

const linkTo = (id: string, words: string): JsonNode => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: `${words} ` },
        {
          type: "wikilink",
          attrs: { targetType: "doc", targetId: id, anchor: null, alias: null, title: "Target" },
        },
      ],
    },
  ],
})
const plain = (words: string): JsonNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: words }] }],
})

const linking = async () =>
  (await runAs(database, owner.actor)(backlinks(target))).flatMap((group) => group.items)

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  const doc = await runAs(
    database,
    owner.actor,
  )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Target" }))
  target = doc.id as EntityId
  const channel = await runAs(
    database,
    owner.actor,
  )(chat.createChannel.execute({ name: "general", kind: "public" }))
  channelId = channel.id as ChannelId
}, 60_000)

afterAll(() => database.drop())

describe("links in chat and comments are references", () => {
  test("a message, a thread reply and an edit record [[links]]; deleting drops them", async () => {
    const root = await runAs(
      database,
      owner.actor,
    )(chat.postMessage.execute({ channelId, body: linkTo(target, "see") as never }))
    const rows = await linking()
    const row = rows.find((item) => item.sourceId === root.id)
    expect(row?.kinds).toEqual(["wikilink"])
    // Named and routed: the channel and the author, the thread it opens in.
    expect(row?.sourceTitle.startsWith("#general · ")).toBe(true)
    expect(row?.channelId).toBe(channelId)

    const reply = await runAs(
      database,
      owner.actor,
    )(
      chat.postMessage.execute({
        channelId,
        threadRootId: root.id as MessageId,
        body: linkTo(target, "reply") as never,
      }),
    )
    expect((await linking()).map((item) => item.sourceId)).toContain(reply.id)

    await runAs(
      database,
      owner.actor,
    )(chat.editMessage.execute({ messageId: root.id as MessageId, body: plain("gone") as never }))
    expect((await linking()).map((item) => item.sourceId)).not.toContain(root.id)
    await runAs(
      database,
      owner.actor,
    )(chat.deleteMessage.execute({ messageId: reply.id as MessageId }))
    expect((await linking()).map((item) => item.sourceId)).not.toContain(reply.id)
  }, 30_000)

  test("a task comment row names its task and opens it", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ key: "REF", name: "Refs", visibility: "workspace" }))
    const boardId = (await runAs(
      database,
      owner.actor,
    )(defaultBoardId(project.id as ProjectId))) as BoardId
    const task = await runAs(database, owner.actor)(createTask.execute({ boardId, title: "Plan" }))
    const comment = await runAs(
      database,
      owner.actor,
    )(createComment.execute({ taskId: task.id as TaskId, body: linkTo(target, "c") as never }))
    const row = (await linking()).find((item) => item.sourceId === comment.id)
    expect(row).toMatchObject({
      sourceType: "comment",
      sourceTitle: "REF-1 Plan",
      projectKey: "REF",
      number: 1,
      parentId: task.id,
      parentType: "task",
    })
  })

  test("the upgrade reindex backfills links older versions did not record", async () => {
    const message = await runAs(
      database,
      owner.actor,
    )(chat.postMessage.execute({ channelId, body: linkTo(target, "old") as never }))
    await database.superuser`delete from "references" where source_id = ${message.id}`
    expect((await linking()).map((item) => item.sourceId)).not.toContain(message.id)
    await runAs(database, system)(reindexSearch)
    expect((await linking()).map((item) => item.sourceId)).toContain(message.id)
  })
})

describe("doc comments on the shared rich-text field", () => {
  test("record [[links]] and notify the people they mention", async () => {
    const ana = await addPerson(database, owner, "Ana", "member")
    const doc = await runAs(
      database,
      owner.actor,
    )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Commented" }))
    const body = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: { id: ana.userId, type: "user", label: "Ana" } },
            { type: "text", text: " see " },
            {
              type: "wikilink",
              attrs: { targetType: "doc", targetId: target, anchor: null, alias: null, title: "T" },
            },
          ],
        },
      ],
    }
    const comment = await runAs(
      database,
      owner.actor,
    )(createDocComment.execute({ docId: doc.id, body: body as never }))
    const row = (await linking()).find((item) => item.sourceId === comment.id)
    expect(row).toMatchObject({ sourceType: "comment", sourceTitle: "Commented", parentId: doc.id })
    const notified = await database.superuser<{ kind: string }[]>`
      select kind from notifications where user_id = ${ana.userId} and entity_id = ${doc.id}`
    expect(notified.map((n) => n.kind)).toEqual(["mention"])
  })
})
