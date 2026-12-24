import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { loadChunks } from "@audit/application/ai/sources"
import { createCalendar, createEvent } from "@audit/application/calendar/commands"
import { listEvents } from "@audit/application/calendar/queries"
import * as chat from "@audit/application/chat/commands"
import { messagePage } from "@audit/application/chat/queries"
import { createDoc, renameDoc, setDocRestricted } from "@audit/application/docs/commands"
import { createDocComment, listDocComments } from "@audit/application/docs/comments"
import { saveDocContent } from "@audit/application/docs/content"
import { readEmbeds } from "@audit/application/docs/embeds"
import { exportDoc, listAnchors, previewDoc } from "@audit/application/docs/queries"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { backlinks } from "@audit/application/references"
import { search } from "@audit/application/search/queries"
import { reindexSearch } from "@audit/application/search/reindex"
import { createTask, updateTask } from "@audit/application/tasks/commands"
import { taskDetail } from "@audit/application/tasks/queries"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type {
  BoardId,
  CalendarId,
  ChannelId,
  DocId,
  EntityId,
  ProjectId,
  TaskId,
  UserId,
} from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace, system } from "@audit/testkit/fixtures"

// Ana may not read "Layoffs plan". Whatever she gets must not carry its title (nor the title it
// had when it was linked), by the rule chips follow; the owner, who can read it, still sees it.
const SECRET = "Layoffs plan"
const OLD = "Offsite"
const RENAMED = "Offsite Lisbon"

let database: TestDatabase
let owner: Person
let ana: Person
let secret: DocId
let offsite: DocId
let roadmap: DocId
let notes: DocId
let taskId: TaskId
let channelId: ChannelId

const spaceId = WORKSPACE_SPACE_ID as EntityId

const text = (value: string): JsonNode => ({ type: "text", text: value })
const wikilink = (targetId: string, title: string, targetType = "doc"): JsonNode => ({
  type: "wikilink",
  attrs: { targetType, targetId, anchor: null, alias: null, title },
})
const mention = (id: string, label: string, type = "doc"): JsonNode => ({
  type: "mention",
  attrs: { id, type, label },
})
const rich = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [...content] }],
})
/** Every place below writes the hidden doc's title next to the word "quartz". */
const body = () =>
  rich(
    text("quartz "),
    wikilink(secret, SECRET),
    text(" and "),
    mention(secret, SECRET),
    text(" near "),
    wikilink(roadmap, "Roadmap"),
    text(" and "),
    wikilink(offsite, OLD),
  )

const leaks = (value: unknown) => {
  const json = JSON.stringify(value)
  return json.includes(SECRET) || json.includes(OLD)
}

const newDoc = (title: string) =>
  runAs(
    database,
    owner.actor,
  )(createDoc.execute({ parentId: spaceId, title })).then((doc) => doc.id as DocId)

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  ana = await addPerson(database, owner, "Ana", "member")

  secret = await newDoc(SECRET)
  offsite = await newDoc(OLD)
  roadmap = await newDoc("Roadmap")
  notes = await newDoc("Notes")
  await runAs(database, owner.actor)(setDocRestricted.execute({ docId: secret, restricted: true }))
  await runAs(
    database,
    owner.actor,
  )(saveDocContent.execute({ docId: notes, ydocState: jsonToState(body()) }))

  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "OPEN", name: "Open", visibility: "workspace" }))
  const boardId = (await runAs(
    database,
    owner.actor,
  )(defaultBoardId(project.id as ProjectId))) as BoardId
  const task = await runAs(
    database,
    owner.actor,
  )(createTask.execute({ boardId, title: "Plan", description: body() as never }))
  taskId = task.id as TaskId

  const channel = await runAs(
    database,
    owner.actor,
  )(chat.createChannel.execute({ name: "general", kind: "public" }))
  channelId = channel.id as ChannelId
  await runAs(database, owner.actor)(chat.postMessage.execute({ channelId, body: body() as never }))

  const calendar = await runAs(
    database,
    owner.actor,
  )(createCalendar.execute({ name: "Team", color: "#336699", projectId: project.id }))
  await runAs(
    database,
    owner.actor,
  )(
    createEvent.execute({
      calendarId: calendar.id as CalendarId,
      title: "Review",
      startsAt: new Date("2026-06-10T15:00:00Z"),
      endsAt: new Date("2026-06-10T16:00:00Z"),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: body() as never,
      attendees: [],
      reminders: [],
    }),
  )
  await runAs(
    database,
    owner.actor,
  )(createDocComment.execute({ docId: notes, body: body() as never }))

  // Linked while Ana could read it; renamed and restricted afterwards.
  await runAs(database, owner.actor)(renameDoc.execute({ docId: offsite, title: RENAMED }))
  await runAs(database, owner.actor)(setDocRestricted.execute({ docId: offsite, restricted: true }))
}, 120_000)

afterAll(() => database.drop())

describe("titles of targets a reader may not see", () => {
  test("search neither finds a source by a hidden title nor shows it in snippets", async () => {
    for (const q of ["layoffs", "offsite"]) {
      const found = await runAs(database, ana.actor)(search({ q }))
      expect(found.hits.map((hit) => hit.title)).toEqual([])
    }
    const hits = (await runAs(database, ana.actor)(search({ q: "quartz" }))).hits
    expect(hits.length).toBeGreaterThan(0)
    expect(leaks(hits.map((hit) => hit.snippet))).toBe(false)
    // Indexed once for every reader: the owner finds the hidden doc by its own title only.
    const ownerHits = await runAs(database, owner.actor)(search({ q: "layoffs" }))
    expect(ownerHits.hits.map((hit) => hit.entityId)).toEqual([secret])
  })

  test("backlink snippets keep the target's own title and hide the others", async () => {
    const groups = await runAs(database, ana.actor)(backlinks(roadmap as EntityId))
    const snippets = groups.flatMap((group) => group.items.map((item) => item.snippet))
    expect(snippets.length).toBeGreaterThan(0)
    expect(snippets.every((snippet) => snippet.includes("Roadmap"))).toBe(true)
    expect(leaks(snippets)).toBe(false)
    const own = await runAs(database, owner.actor)(backlinks(secret as EntityId))
    expect(own.flatMap((group) => group.items.map((item) => item.snippet))).toContainEqual(
      expect.stringContaining(SECRET),
    )
  })

  test("portable and lossless exports show the hidden target as restricted", async () => {
    for (const mode of ["portable", "lossless"] as const) {
      const exported = await runAs(database, ana.actor)(exportDoc(notes, "md", mode))
      expect(exported.body).toContain("Restricted item")
      expect(leaks(exported.body)).toBe(false)
    }
    const html = await runAs(database, ana.actor)(exportDoc(notes, "html"))
    expect(leaks(html.body)).toBe(false)
    const byOwner = await runAs(database, owner.actor)(exportDoc(notes, "md"))
    expect(byOwner.body).toContain(SECRET)
  })

  test("rich text in API answers keeps the id but not the title", async () => {
    const task = await runAs(database, ana.actor)(taskDetail(taskId))
    expect(leaks(task.description)).toBe(false)
    expect(JSON.stringify(task.description)).toContain(secret)
    expect(JSON.stringify(await runAs(database, owner.actor)(taskDetail(taskId)))).toContain(SECRET)

    const page = await runAs(database, ana.actor)(messagePage(channelId, {}, ana.userId as UserId))
    expect(page.messages.length).toBe(1)
    expect(leaks(page.messages)).toBe(false)

    const events = await runAs(
      database,
      ana.actor,
    )(listEvents({ from: "2026-06-01T00:00:00Z", to: "2026-07-01T00:00:00Z" }))
    expect(events.length).toBe(1)
    expect(leaks(events)).toBe(false)

    const comments = await runAs(database, ana.actor)(listDocComments(notes))
    expect(comments.length).toBe(1)
    expect(leaks(comments)).toBe(false)

    expect(leaks(await runAs(database, ana.actor)(previewDoc(notes, null)))).toBe(false)
    const embeds = await runAs(database, ana.actor)(readEmbeds([{ targetId: notes, anchor: null }]))
    expect(embeds.length).toBe(1)
    expect(leaks(embeds)).toBe(false)
    expect(leaks(await runAs(database, ana.actor)(listAnchors(notes)))).toBe(false)
  })

  test("AI retrieval chunks hold no hidden title", async () => {
    const chunks = await runAs(database, system)(loadChunks(notes))
    expect(chunks?.chunks.length).toBeGreaterThan(0)
    expect(leaks(chunks)).toBe(false)
  })

  test("an edit by a person who reads the titles masked stores the real ones", async () => {
    const masked = (await runAs(database, ana.actor)(taskDetail(taskId))).description as JsonNode
    const edited = {
      ...masked,
      content: [...(masked.content ?? []), { type: "paragraph", content: [text("ana")] }],
    }
    await runAs(database, ana.actor)(updateTask.execute({ taskId, description: edited as never }))
    const stored = JSON.stringify(await runAs(database, owner.actor)(taskDetail(taskId)))
    expect(stored).toContain(SECRET)
    expect(stored).toContain(RENAMED)
    expect(stored).toContain("ana")
  })

  test("a reindex cleans search text and snippets older versions wrote", async () => {
    await database.superuser`update entities set search_text = ${`quartz ${SECRET}`} where id = ${notes}`
    await database.superuser`update docs set content_text = ${`quartz ${SECRET}`} where id = ${notes}`
    await database.superuser`update "references" set snippet = ${`quartz ${SECRET} Roadmap`}
      where source_id = ${notes} and target_id = ${roadmap}`
    await database.superuser`delete from derived_upgrades`
    // Until the rebuild has run, old rows may quote hidden titles: search shows no snippets.
    const before = (await runAs(database, ana.actor)(search({ q: "quartz" }))).hits
    expect(before.length).toBeGreaterThan(0)
    expect(before.every((hit) => hit.snippet === "")).toBe(true)

    await runAs(database, system)(reindexSearch)

    expect((await runAs(database, ana.actor)(search({ q: "layoffs" }))).hits).toEqual([])
    const groups = await runAs(database, ana.actor)(backlinks(roadmap as EntityId))
    expect(leaks(groups)).toBe(false)
    const [row] = await database.superuser<{ content_text: string }[]>`
      select content_text from docs where id = ${notes}`
    expect(row?.content_text).toContain("quartz")
    expect(row?.content_text).not.toContain(SECRET)
    const done = await database.superuser<{ name: string }[]>`select name from derived_upgrades`
    expect(done.map((upgrade) => upgrade.name)).toEqual(["references-shared-text-1"])
  })
})

describe("edits by a person who reads hidden links masked", () => {
  test("keep each hidden link's alias, matched in order; a copy takes the last one", async () => {
    const aliased = (alias: string): JsonNode => ({
      type: "wikilink",
      attrs: { targetType: "doc", targetId: secret, anchor: null, alias, title: SECRET },
    })
    const description = {
      type: "doc",
      content: [
        { type: "paragraph", content: [text("one "), aliased("first plan")] },
        { type: "paragraph", content: [text("two "), aliased("second plan")] },
      ],
    }
    await runAs(
      database,
      owner.actor,
    )(updateTask.execute({ taskId, description: description as never }))
    const masked = (await runAs(database, ana.actor)(taskDetail(taskId))).description as JsonNode
    expect(JSON.stringify(masked)).not.toContain("plan")
    const [first, second] = masked.content ?? []
    // Ana moves the second paragraph above a new one and copies its link.
    const link = second?.content?.[1] as JsonNode
    const edited = {
      ...masked,
      content: [
        first,
        { type: "paragraph", content: [text("moved "), ...(second?.content ?? []).slice(1)] },
        { type: "paragraph", content: [text("copy "), link] },
      ],
    }
    await runAs(database, ana.actor)(updateTask.execute({ taskId, description: edited as never }))
    const stored = (await runAs(database, owner.actor)(taskDetail(taskId))).description as JsonNode
    const aliases = (stored.content ?? []).map((block) => block.content?.[1]?.attrs?.["alias"])
    expect(aliases).toEqual(["first plan", "second plan", "second plan"])
    expect(JSON.stringify(stored)).toContain("moved")
  })
})
