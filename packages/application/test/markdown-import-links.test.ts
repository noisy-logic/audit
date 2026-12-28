import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { createDoc, importDoc } from "@audit/application/docs/commands"
import { loadDocState, saveDocContent } from "@audit/application/docs/content"
import { exportDoc, getDoc, listAnchors, previewDoc } from "@audit/application/docs/queries"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, DocId, EntityId, ProjectId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { extractLinks } from "@audit/editor/links"
import { jsonToState } from "@audit/editor/ydoc"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

let database: TestDatabase
let owner: Person
let ana: Person
const spaceId = WORKSPACE_SPACE_ID as EntityId

const as = (person: Person) => runAs(database, person.actor)
const importMarkdown = (markdown: string, title: string) =>
  as(owner)(importDoc.execute({ parentId: spaceId, title, markdown }))
const contentOf = async (docId: DocId) => (await as(owner)(loadDocState(docId))).content as JsonNode
const link = (targetType: string, targetId: string, title: string): JsonNode => ({
  type: "wikilink",
  attrs: { targetType, targetId, anchor: null, alias: null, title },
})

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  ana = await addPerson(database, owner, "Ana Souza", "member")
  await as(owner)(createProject.execute({ name: "Engineering", visibility: "workspace" }))
}, 60_000)

afterAll(() => database.drop())

describe("a single imported Markdown file", () => {
  test("gets heading and block ids, so heading links, previews and embeds find them", async () => {
    const doc = await importMarkdown("# Goals\n\nShip it.\n\n## Risks\n\nNone.\n", "Plan")
    const anchors = await as(owner)(listAnchors(doc.id as DocId))
    expect(anchors.filter((a) => a.kind === "heading").map((a) => a.text)).toEqual([
      "Goals",
      "Risks",
    ])
    expect(anchors.some((a) => a.kind === "block" && a.text === "Ship it.")).toBe(true)
    const risks = anchors.find((a) => a.text === "Risks")!
    const preview = await as(owner)(previewDoc(doc.id as DocId, risks.anchorId))
    expect(JSON.stringify(preview.content)).toContain("None.")
  })

  test("its front matter's title names it, before the file's name, and is no property", async () => {
    const doc = await importMarkdown(
      "---\ntitle: R2 Imported plan\nstatus: draft\n---\n\n# Goals\n",
      "r2-flow-import",
    )
    const read = await as(owner)(getDoc(doc.id as DocId))
    expect(read.title).toBe("R2 Imported plan")
    expect(Object.keys(read.properties)).toEqual(["status"])
    // Without one, the file's name.
    const plain = await importMarkdown("---\nstatus: draft\n---\n\n# Goals\n", "plain-file")
    expect((await as(owner)(getDoc(plain.id as DocId))).title).toBe("plain-file")
  })

  test("an anchor naming a heading without an id falls back to its text", async () => {
    const doc = await as(owner)(createDoc.execute({ parentId: spaceId, title: "Old import" }))
    const content = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Scope" }] },
        { type: "paragraph", content: [{ type: "text", text: "Only this." }] },
      ],
    }
    // As older versions stored an import: no ids at all.
    await database.superuser`update docs set content = ${content} where id = ${doc.id}`
    const preview = await as(owner)(previewDoc(doc.id as DocId, "scope"))
    expect(JSON.stringify(preview.content)).toContain("Only this.")
  })
})

describe("links a portable export writes", () => {
  test("import back to the task, person and channel they named", async () => {
    const project = (await as(owner)(
      defaultBoardId(
        (
          await database.superuser<
            { id: ProjectId }[]
          >`select id from projects where slug = 'engineering'`
        )[0]!.id,
      ),
    )) as BoardId
    const task = await as(owner)(createTask.execute({ boardId: project, title: "Ship" }))
    const channel = await as(owner)(chat.createChannel.execute({ name: "launch", kind: "public" }))
    const source = await as(owner)(createDoc.execute({ parentId: spaceId, title: "Hub" }))
    const links = [
      link("task", task.id, "Ship"),
      link("user", ana.userId, "Ana Souza"),
      link("channel", channel.id, "launch"),
    ]
    await as(owner)(
      saveDocContent.execute({
        docId: source.id,
        ydocState: jsonToState({ type: "doc", content: [{ type: "paragraph", content: links }] }),
      }),
    )
    const portable = await as(owner)(exportDoc(source.id as DocId, "md", "portable"))
    // A task without its own text is written bare.
    expect(portable.body).toContain("engineering#1")
    expect(portable.body).not.toContain("[[engineering#1]]")
    expect(portable.body).toContain("[[@Ana Souza]]")
    expect(portable.body).toContain("[[~launch]]")

    const imported = await importMarkdown(portable.body, "Hub again")
    expect(imported.issues).toEqual([])
    const targets = extractLinks(await contentOf(imported.id as DocId)).map((l) => [
      l.targetType,
      l.targetId,
    ])
    expect(targets).toEqual([
      ["task", task.id],
      ["user", ana.userId],
      ["channel", channel.id],
    ])
  })

  test("a name several items answer stays unresolved and is reported", async () => {
    // Two docs of the same title, equally near the import.
    await as(owner)(createDoc.execute({ parentId: spaceId, title: "Standup" }))
    await as(owner)(createDoc.execute({ parentId: spaceId, title: "Standup" }))
    const imported = await importMarkdown("See [[Standup]] and [[Nothing here]].\n", "Twins")
    expect(imported.issues).toEqual([
      { code: "ambiguous_link", path: "", subject: "Standup" },
      { code: "unresolved_link", path: "", subject: "Nothing here" },
    ])
    expect(
      extractLinks(await contentOf(imported.id as DocId)).every((l) => l.targetId === null),
    ).toBe(true)
  })

  test("a [[Title]] typed in source mode resolves on save", async () => {
    const target = await as(owner)(createDoc.execute({ parentId: spaceId, title: "Roadmap" }))
    const doc = await as(owner)(createDoc.execute({ parentId: spaceId, title: "Typed" }))
    await as(owner)(
      saveDocContent.execute({
        docId: doc.id,
        ydocState: jsonToState({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "wikilink",
                  attrs: {
                    targetType: "doc",
                    targetId: null,
                    anchor: null,
                    alias: null,
                    title: "Roadmap",
                  },
                },
              ],
            },
          ],
        }),
      }),
    )
    expect(extractLinks(await contentOf(doc.id as DocId)).map((l) => l.targetId)).toEqual([
      target.id,
    ])
  })
})
