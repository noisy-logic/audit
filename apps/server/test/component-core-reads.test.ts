/**
 * Core's services a component reaches for a person, through the real server: tasks by condition
 * (theirs, a project's changed in a window), linking tasks, a doc's content and replacing it,
 * a project's channel, a channel's latest messages, what every reader of an item may read, and
 * `[[wikilinks]]` resolved among what the person may read in what a component writes for them.
 * Each answers only what the person may see; the assistant may link tasks for a person but may
 * not rewrite a doc on its own.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { postMessage } from "@audit/application/chat/commands"
import { importDoc, setDocRestricted } from "@audit/application/docs/commands"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, ChannelId, EntityId, ProjectId } from "@audit/domain/ids"
import { extractLinks } from "@audit/editor/links"
import { markdownToJson } from "@audit/editor/markdown"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
const attempt = async (work) => {
  try {
    return Response.json({ ok: (await work()) ?? null })
  } catch (error) {
    return Response.json({ error: String(error._tag ?? "Error") + ": " + String(error.message ?? error) })
  }
}
export default {
  activate: async (host) => {
    const as = (person, assistant) => (assistant ? person.assistant() : person)
    host.http.route("POST", "/tasks", async ({ request, person }) => {
      const query = await request.json()
      return attempt(() =>
        host.tasks.list(person.userId, {
          ...query,
          ...(query.updatedFrom === undefined ? {} : { updatedFrom: new Date(query.updatedFrom) }),
        }),
      )
    })
    host.http.route("POST", "/link", async ({ request, person }) => {
      const body = await request.json()
      return attempt(() => host.tasks.link(as(person, body.assistant), body.taskId, body.targetId, body.kind))
    })
    host.http.route("POST", "/comment", async ({ request, person }) => {
      const body = await request.json()
      return attempt(() => host.tasks.comment(person, body.taskId, body.markdown))
    })
    host.http.route("GET", "/docs/:id", async ({ params, person }) =>
      attempt(() => host.docs.content(person.userId, params.id)))
    host.http.route("POST", "/docs/:id", async ({ params, request, person }) => {
      const body = await request.json()
      return attempt(() =>
        host.docs.edit(as(person, body.assistant), params.id, {
          markdown: body.markdown,
          ...(body.baseContentHash === undefined ? {} : { baseContentHash: body.baseContentHash }),
        }),
      )
    })
    host.http.route("POST", "/resolve", async ({ request, person }) =>
      attempt(async () => host.richText.resolveLinks(person.userId, (await request.json()).markdown)))
    host.http.route("GET", "/channel/:projectId", async ({ params, person }) =>
      attempt(() => host.projects.channel(person.userId, params.projectId)))
    host.http.route("GET", "/recent/:channelId", async ({ params, person }) =>
      attempt(() => host.chat.recent(person.userId, params.channelId, 10)))
    host.http.route("POST", "/docs/:id/comment", async ({ params, request, person }) => {
      const body = await request.json()
      return attempt(() =>
        host.docs.comment(as(person, body.assistant), params.id, { markdown: body.markdown, quote: body.quote }),
      )
    })
    host.http.route("GET", "/docs/:id/paragraph", async ({ params, query, person }) =>
      attempt(() => host.docs.paragraph(person.userId, params.id, query.get("quote"))))
    host.http.route("POST", "/docs/:id/paragraph", async ({ params, request, person }) => {
      const body = await request.json()
      return attempt(() => host.docs.editParagraph(as(person, body.assistant), params.id, body.edit))
    })
    host.http.route("GET", "/docs/:id/mentions", async ({ params, person }) =>
      attempt(() => host.docs.unlinkedMentions(person.userId, params.id)))
    host.http.route("POST", "/docs/:id/mentions", async ({ params, request, person }) => {
      const body = await request.json()
      return attempt(() => host.docs.linkMention(as(person, body.assistant), params.id, body.sourceId))
    })
    host.http.route("GET", "/columns/:boardId", async ({ params, person }) =>
      attempt(() => host.tasks.columns(person.userId, params.boardId)))
    host.http.route("POST", "/shared", async ({ request }) => {
      const body = await request.json()
      return attempt(() => host.items.sharedWithReadersOf(body.itemId, body.itemIds))
    })
  },
}
`

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let ownerCookie: string
let memberCookie: string
let openProject: ProjectId
let hiddenProject: ProjectId
let shipId: string
let otherId: string
let hiddenTaskId: string
let notesId: string
let secretId: string
let channelId: ChannelId
let planId: string
let boardId: string

const as = (person: Person) => runAs(db, person.actor)

const call = async (
  cookie: string,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<{ ok?: unknown; error?: string }> => {
  const response =
    method === "GET"
      ? await api.get(`/api/components/svc${path}`, cookie)
      : await api.post(`/api/components/svc${path}`, cookie, body ?? {})
  expect(response.status).toBe(200)
  return (await response.json()) as { ok?: unknown; error?: string }
}

const newTask = async (boardId: BoardId, title: string, assignees: ReadonlyArray<string> = []) =>
  (await as(owner)(createTask.execute({ boardId, title, assignees: assignees as never })))
    .id as string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const bundle = await buildCustom(db.config.componentsDir, "svc", SERVER, {
    permissions: ["members.read", "content.read", "content.write", "content.read_all", "assistant"],
  })
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia Lund", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  expect((await api.install(bundle, ownerCookie)).status).toBe(200)

  openProject = (await as(owner)(createProject.execute({ name: "Wiki" }))).id
  hiddenProject = (
    await as(owner)(createProject.execute({ name: "Hidden", visibility: "restricted" }))
  ).id
  const board = (await as(owner)(defaultBoardId(openProject)))!
  boardId = board
  planId = (
    await as(owner)(
      importDoc.execute({
        parentId: WORKSPACE_SPACE_ID as EntityId,
        title: "Plan",
        markdown: "Ship on Monday.\n\nReview on Friday.",
      }),
    )
  ).id
  const hiddenBoard = (await as(owner)(defaultBoardId(hiddenProject)))!
  shipId = await newTask(board, "Ship it", [member.userId])
  otherId = await newTask(board, "Someone else's")
  hiddenTaskId = await newTask(hiddenBoard, "Quiet task", [owner.userId])
  const space = WORKSPACE_SPACE_ID as EntityId
  notesId = (
    await as(owner)(importDoc.execute({ parentId: space, title: "Notes", markdown: "Plain." }))
  ).id
  secretId = (
    await as(owner)(
      importDoc.execute({ parentId: space, title: "Secret plan", markdown: "Owner only." }),
    )
  ).id
  await as(owner)(setDocRestricted.execute({ docId: secretId as never, restricted: true }))
  await as(owner)(
    importDoc.execute({
      parentId: space,
      title: "Index",
      markdown: `See [[Secret plan]]<!--audit:doc:${secretId}--> and [[Notes]]<!--audit:doc:${notesId}-->.`,
    }),
  )
  channelId = (await call(memberCookie, "GET", `/channel/${openProject}`)).ok as ChannelId
  for (const text of ["First", "Second"]) {
    await as(owner)(
      postMessage.execute({ channelId, body: markdownToJson(text) as never } as never),
    )
  }
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

const ids = (answer: { ok?: unknown }) =>
  (answer.ok as ReadonlyArray<{ id: string }>).map((task) => task.id)

/** The wikilink targets in Markdown, by the title shown. */
const targetsOf = (markdown: string) =>
  Object.fromEntries(extractLinks(markdownToJson(markdown)).map((l) => [l.title, l.targetId]))

test("tasks.list answers the person's open tasks, and only those they may see", async () => {
  const mine = await call(memberCookie, "POST", "/tasks", { assignee: member.userId, open: true })
  expect(ids(mine)).toEqual([shipId])
  expect(mine.ok).toContainEqual(
    expect.objectContaining({ id: shipId, priority: "none", updatedAt: expect.any(String) }),
  )
  // The owner's task in the hidden project is theirs to see, not Mia's.
  expect(ids(await call(ownerCookie, "POST", "/tasks", { assignee: owner.userId }))).toEqual([
    hiddenTaskId,
  ])
  expect(ids(await call(memberCookie, "POST", "/tasks", { assignee: owner.userId }))).toEqual([])
})

test("tasks.list answers a project's tasks changed in a window, most recent first", async () => {
  const changed = await call(memberCookie, "POST", "/tasks", {
    projectId: openProject,
    updatedFrom: new Date(Date.now() - 60_000).toISOString(),
  })
  expect(ids(changed)).toEqual([otherId, shipId])
  const later = await call(memberCookie, "POST", "/tasks", {
    projectId: openProject,
    updatedFrom: new Date(Date.now() + 60_000).toISOString(),
  })
  expect(ids(later)).toEqual([])
  expect((await call(memberCookie, "POST", "/tasks", { limit: 0 })).error).toContain("limit")
  expect(ids(await call(memberCookie, "POST", "/tasks", { projectId: hiddenProject }))).toEqual([])
})

test("tasks.link links for the person and for the assistant, never to a task they cannot read", async () => {
  expect(
    await call(memberCookie, "POST", "/link", {
      taskId: shipId,
      targetId: otherId,
      kind: "blocks",
    }),
  ).toEqual({ ok: null })
  expect(
    await call(memberCookie, "POST", "/link", {
      taskId: otherId,
      targetId: shipId,
      kind: "relates",
      assistant: true,
    }),
  ).toEqual({ ok: null })
  const hidden = await call(memberCookie, "POST", "/link", {
    taskId: shipId,
    targetId: hiddenTaskId,
    kind: "relates",
  })
  expect(hidden.error).toMatch(/NotFound|Forbidden/)
  expect(
    (await call(memberCookie, "POST", "/link", { taskId: shipId, targetId: otherId, kind: "x" }))
      .error,
  ).toContain("kind")
})

test("docs.content masks what the person may not read; docs.edit refuses a stale edit and the assistant", async () => {
  const index = (await call(ownerCookie, "POST", "/resolve", { markdown: "x" })).ok
  expect(index).toBe("x")
  const notes = (await call(memberCookie, "GET", `/docs/${notesId}`)).ok as {
    markdown: string
    contentHash: string
    text: string
  }
  expect(notes.text).toContain("Plain.")
  expect((await call(memberCookie, "GET", `/docs/${secretId}`)).ok).toBeNull()
  const edited = await call(memberCookie, "POST", `/docs/${notesId}`, {
    markdown: "Now see [[Secret plan]] and [[wiki#1]].",
    baseContentHash: notes.contentHash,
  })
  expect(edited.ok).toMatchObject({ id: notesId, title: "Notes" })
  const after = (await call(ownerCookie, "GET", `/docs/${notesId}`)).ok as { markdown: string }
  // Mia cannot see the secret plan: her link to it stays unresolved; the task resolves.
  expect(after.markdown).toContain("Now see [[Secret plan]] and wiki#1.")
  const [link] = await db.superuser`
    select 1 from "references" where source_id = ${notesId} and target_id = ${shipId}`
  expect(link).toBeDefined()
  const stale = await call(memberCookie, "POST", `/docs/${notesId}`, {
    markdown: "Again.",
    baseContentHash: notes.contentHash,
  })
  expect(stale.error).toContain("Conflict")
  const byAssistant = await call(memberCookie, "POST", `/docs/${notesId}`, {
    markdown: "Rewritten.",
    assistant: true,
  })
  expect(byAssistant.error).toBeDefined()
  expect(
    ((await call(ownerCookie, "GET", `/docs/${notesId}`)).ok as { text: string }).text,
  ).not.toContain("Rewritten")
})

test("wikilinks resolve among what the person may read, in answers and in what is written", async () => {
  const resolved = (
    await call(memberCookie, "POST", "/resolve", {
      markdown: `Read [[Notes]], not [[Secret plan]] nor [[Spoof]]<!--audit:doc:${secretId}-->; then [[wiki#1]], not [[hidden#1]].`,
    })
  ).ok as string
  const links = targetsOf(resolved)
  expect(links["Notes"]).toBe(notesId)
  expect(links["Secret plan"]).toBeNull()
  expect(links["Spoof"]).toBeNull()
  expect(links["wiki#1"]).toBe(shipId)
  // A project Mia holds no role on answers as none would: [[hidden#1]] is heading 1 of a doc.
  expect(links["hidden"]).toBeNull()
  expect(resolved).not.toContain(secretId)
  expect(resolved).not.toContain(hiddenTaskId)
  // The owner sees both.
  const owners = (
    await call(ownerCookie, "POST", "/resolve", { markdown: "[[Secret plan]] [[hidden#1]]" })
  ).ok as string
  expect(owners).toContain(secretId)
  expect(owners).toContain(hiddenTaskId)
  // Refs written plain link the same way; one to a task hidden from the writer stays text.
  const plain = (
    await call(memberCookie, "POST", "/resolve", { markdown: "After wiki#1, not hidden#1." })
  ).ok as string
  expect(targetsOf(plain)["wiki#1"]).toBe(shipId)
  expect(targetsOf(plain)["hidden#1"]).toBeUndefined()
  // Kept as text, escaped: never a link.
  expect(plain).toContain(String.raw`not hidden\#1.`)
  expect(plain).not.toContain(hiddenTaskId)
  expect(
    (await call(memberCookie, "POST", "/comment", { taskId: shipId, markdown: "See [[wiki#2]]" }))
      .ok,
  ).toMatchObject({ id: expect.any(String) })
})

test("projects.channel and chat.recent answer only what the person may read", async () => {
  expect(channelId).toEqual(expect.any(String))
  expect((await call(memberCookie, "GET", `/channel/${hiddenProject}`)).ok).toBeNull()
  expect((await call(ownerCookie, "GET", `/channel/${hiddenProject}`)).ok).toEqual(
    expect.any(String),
  )
  const recent = (await call(memberCookie, "GET", `/recent/${channelId}`)).ok as ReadonlyArray<{
    text: string
    authorName: string
  }>
  expect(recent.map((message) => message.text)).toEqual(["First", "Second"])
  const hiddenChannel = (await call(ownerCookie, "GET", `/channel/${hiddenProject}`)).ok as string
  expect((await call(memberCookie, "GET", `/recent/${hiddenChannel}`)).ok).toBeNull()
})

test("docs.paragraph pins one paragraph; docs.editParagraph lands there only while it is unchanged", async () => {
  type Paragraph = { blockId: string; blockHash: string; text: string }
  const at = async (quote: string) =>
    (
      await call(
        memberCookie,
        "GET",
        `/docs/${planId}/paragraph?quote=${encodeURIComponent(quote)}`,
      )
    ).ok as Paragraph | null
  const monday = (await at("Monday"))!
  const friday = (await at("Friday"))!
  expect(monday.text).toBe("Ship on Monday.")
  expect(monday.blockId).not.toBe(friday.blockId)
  expect(await at("Sunday")).toBeNull()
  const edit = (paragraph: Paragraph, quote: string, replacement: string, assistant = false) =>
    call(memberCookie, "POST", `/docs/${planId}/paragraph`, {
      assistant,
      edit: { blockId: paragraph.blockId, blockHash: paragraph.blockHash, quote, replacement },
    })
  // The assistant may not rewrite a paragraph on its own.
  expect((await edit(friday, "Friday", "Thursday", true)).error).toBeDefined()
  expect(await edit(friday, "Friday", "Thursday")).toEqual({ ok: null })
  // A change in another paragraph does not matter.
  expect(await edit(monday, "Monday", "Tuesday")).toEqual({ ok: null })
  const content = (await call(memberCookie, "GET", `/docs/${planId}`)).ok as { text: string }
  expect(content.text).toContain("Ship on Tuesday.")
  expect(content.text).toContain("Review on Thursday.")
  // Its own paragraph changed since: refused.
  expect((await edit(monday, "Tuesday", "Wednesday")).error).toContain("Conflict")
})

test("docs.content names who answers for the doc; editParagraph resolves the comment that suggested it", async () => {
  const doc = (
    await as(member)(
      importDoc.execute({
        parentId: WORKSPACE_SPACE_ID as EntityId,
        title: "Suggested",
        markdown: "Due on Friday.",
      }),
    )
  ).id
  await db.superuser`update docs set last_edited_by = ${member.userId} where id = ${doc}`
  expect((await call(ownerCookie, "GET", `/docs/${doc}`)).ok).toMatchObject({
    author: member.userId,
  })
  const comment = (
    await call(memberCookie, "POST", `/docs/${doc}/comment`, {
      markdown: "Moved to Monday.",
      quote: "Friday",
      assistant: true,
    })
  ).ok as { id: string }
  const paragraph = (await call(memberCookie, "GET", `/docs/${doc}/paragraph?quote=Friday`)).ok as {
    blockId: string
    blockHash: string
  }
  expect(
    await call(memberCookie, "POST", `/docs/${doc}/paragraph`, {
      edit: { ...paragraph, quote: "Friday", replacement: "Monday", commentId: comment.id },
    }),
  ).toEqual({ ok: null })
  const [row] = await db.superuser<Array<{ resolved_at: Date | null }>>`
    select resolved_at from comments where id = ${comment.id}`
  expect(row?.resolved_at).not.toBeNull()
})

test("docs.unlinkedMentions lists what names a doc unlinked; linkMention links it as the person only", async () => {
  const space = WORKSPACE_SPACE_ID as EntityId
  const target = (
    await as(owner)(importDoc.execute({ parentId: space, title: "Quokka handbook", markdown: "." }))
  ).id
  const source = (
    await as(owner)(
      importDoc.execute({
        parentId: space,
        title: "Onboarding",
        markdown: "Read the Quokka handbook first.",
      }),
    )
  ).id
  const quiet = (
    await as(owner)(
      importDoc.execute({
        parentId: space,
        title: "Quiet notes",
        markdown: "The Quokka handbook, privately.",
      }),
    )
  ).id
  await as(owner)(setDocRestricted.execute({ docId: quiet as never, restricted: true }))
  const listed = (await call(memberCookie, "GET", `/docs/${target}/mentions`)).ok as ReadonlyArray<{
    sourceId: string
    canLink: boolean
  }>
  // Mia does not see the restricted notes among them.
  expect(listed).toEqual([expect.objectContaining({ sourceId: source, canLink: true })])
  expect((await call(memberCookie, "GET", `/docs/${secretId}/mentions`)).ok).toBeNull()
  // Linking rewrites what people wrote: the assistant may not do it on its own.
  expect(
    (
      await call(memberCookie, "POST", `/docs/${target}/mentions`, {
        sourceId: source,
        assistant: true,
      })
    ).error,
  ).toBeDefined()
  expect(
    await call(memberCookie, "POST", `/docs/${target}/mentions`, { sourceId: source }),
  ).toEqual({ ok: null })
  expect((await call(memberCookie, "GET", `/docs/${target}/mentions`)).ok).toEqual([])
  expect(
    (await call(memberCookie, "POST", `/docs/${target}/mentions`, { sourceId: source })).error,
  ).toContain("Conflict")
})

test("docs.comment comments for the person or the assistant, links resolved for them", async () => {
  const comment = (assistant: boolean) =>
    call(memberCookie, "POST", `/docs/${planId}/comment`, {
      markdown: "See [[wiki#1]].",
      quote: "Ship on",
      assistant,
    })
  expect((await comment(false)).ok).toMatchObject({ id: expect.any(String) })
  expect((await comment(true)).ok).toMatchObject({ id: expect.any(String) })
  expect(
    (await call(memberCookie, "POST", `/docs/${secretId}/comment`, { markdown: "x" })).error,
  ).toMatch(/NotFound|Forbidden/)
})

test("tasks.columns names each column's work-in-progress limit and count", async () => {
  const columns = (await call(memberCookie, "GET", `/columns/${boardId}`)).ok as ReadonlyArray<{
    wipLimit: number | null
    taskCount: number
  }>
  expect(columns.reduce((sum, column) => sum + column.taskCount, 0)).toBe(2)
  expect(columns.every((column) => column.wipLimit === null)).toBe(true)
})

test("items.sharedWithReadersOf keeps what every reader of the item may read", async () => {
  const shared = await call(ownerCookie, "POST", "/shared", {
    itemId: channelId,
    itemIds: [shipId, hiddenTaskId, secretId, notesId],
  })
  expect(new Set(shared.ok as ReadonlyArray<string>)).toEqual(new Set([shipId, notesId]))
  const hiddenChannel = (await call(ownerCookie, "GET", `/channel/${hiddenProject}`)).ok as string
  const inHidden = await call(ownerCookie, "POST", "/shared", {
    itemId: hiddenChannel,
    itemIds: [hiddenTaskId, secretId],
  })
  // Only the owner reads the hidden project's channel, and the owner reads both.
  expect(new Set(inHidden.ok as ReadonlyArray<string>)).toEqual(new Set([hiddenTaskId, secretId]))
})
