import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { loadChunks } from "@audit/application/ai/sources"
import { createCalendar, createEvent, updateEvent } from "@audit/application/calendar/commands"
import { listEvents } from "@audit/application/calendar/queries"
import * as chat from "@audit/application/chat/commands"
import { messagePage } from "@audit/application/chat/queries"
import {
  createDoc,
  createDocVersion,
  deleteDoc,
  renameDoc,
  restoreDocVersion,
  setDocRestricted,
} from "@audit/application/docs/commands"
import { getDocById, getTask } from "@audit/application/ai/tool-commands"
import { threadToDoc } from "@audit/application/chat/thread-doc"
import {
  createDocComment,
  listDocComments,
  updateDocComment,
} from "@audit/application/docs/comments"
import { saveDocContent } from "@audit/application/docs/content"
import { exportMine } from "@audit/application/people/commands"
import { readEmbeds } from "@audit/application/docs/embeds"
import { exportDoc, listAnchors, previewDoc } from "@audit/application/docs/queries"
import { createProject, deleteProject, restoreProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { backlinks } from "@audit/application/references"
import { search } from "@audit/application/search/queries"
import { reindexSearch, reindexSearchInBatches } from "@audit/application/search/reindex"
import { createComment, createTask, updateTask } from "@audit/application/tasks/commands"
import { taskDetail } from "@audit/application/tasks/queries"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type {
  BoardId,
  ChannelId,
  DocId,
  EntityId,
  ProjectId,
  TaskId,
  UserId,
} from "@audit/domain/ids"
import type { CalendarId } from "@audit/domain/calendar/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import {
  addPerson,
  exitAs,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"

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
let boardId: BoardId
let calendarId: CalendarId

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
  boardId = (await runAs(database, owner.actor)(defaultBoardId(project.id as ProjectId))) as BoardId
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
  calendarId = calendar.id as CalendarId
  await runAs(
    database,
    owner.actor,
  )(
    createEvent.execute({
      calendarId,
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

  test("a reindex cleans search text, snippets and chunks older versions wrote", async () => {
    // A doc in the trash holding the same links: the rebuild must neither fail on it nor skip it.
    const trashed = await newDoc("Trashed")
    await runAs(
      database,
      owner.actor,
    )(saveDocContent.execute({ docId: trashed, ydocState: jsonToState(body()) }))
    await runAs(database, owner.actor)(deleteDoc.execute({ docId: trashed }))
    for (const id of [notes, trashed]) {
      await database.superuser`update entities set search_text = ${`quartz ${SECRET}`} where id = ${id}`
      await database.superuser`update docs set content_text = ${`quartz ${SECRET}`} where id = ${id}`
      await database.superuser`insert into embeddings (entity_id, chunk, text, content_hash)
        values (${id}, 0, ${`quartz ${SECRET}`}, 'old') on conflict (entity_id, chunk)
        do update set text = excluded.text, content_hash = excluded.content_hash`
    }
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
    const left = await database.superuser<{ id: string }[]>`
      select id from entities where search_text like ${`%${SECRET}%`}
      union all select id from docs where content_text like ${`%${SECRET}%`}`
    expect(left.length).toBe(0)
    const chunks = await database.superuser<{ entity_id: string; text: string }[]>`
      select entity_id, text from embeddings where entity_id in (${notes}, ${trashed})`
    // The live doc's chunks are rebuilt without the title; the trashed doc's are removed.
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks.every((chunk) => chunk.entity_id === notes)).toBe(true)
    expect(leaks(chunks)).toBe(false)
    const done = await database.superuser<{ name: string }[]>`select name from derived_upgrades`
    expect(done.map((upgrade) => upgrade.name)).toEqual(["references-shared-text-2"])
  })

  test("one bad row neither stops the rebuild nor marks it done while a retry may help", async () => {
    const message = await runAs(
      database,
      owner.actor,
    )(chat.postMessage.execute({ channelId, body: rich(text("bad row")) as never }))
    // A body no version writes: its mention id is not an id, so deriving its references fails.
    const broken = rich(text("bad row "), mention("not-an-id", "x", "user"))
    await database.superuser`update messages set body = ${broken} where id = ${message.id}`
    await database.superuser`update entities set search_text = ${`quartz ${SECRET}`} where id = ${notes}`
    await database.superuser`delete from derived_upgrades`

    const early = await exitAs(database, system)(reindexSearchInBatches(2, { lastTry: false }))
    expect(early._tag).toBe("Failure")
    expect(JSON.stringify(early)).toContain("ReindexIncomplete")
    // The rows after the bad one were still rebuilt; the upgrade waits for the next try.
    const [rebuilt] = await database.superuser<{ search_text: string }[]>`
      select search_text from entities where id = ${notes}`
    expect(rebuilt?.search_text).not.toContain(SECRET)
    expect(await database.superuser`select name from derived_upgrades`).toEqual([])

    const last = await runAs(database, system)(reindexSearchInBatches(2, { lastTry: true }))
    expect(last.failed).toBe(1)
    const done = await database.superuser<{ name: string }[]>`select name from derived_upgrades`
    expect(done.map((upgrade) => upgrade.name)).toEqual(["references-shared-text-2"])
    await database.superuser`update messages set body = ${rich(text("bad row"))} where id = ${message.id}`
  })

  test("restoring a project from the trash derives its entities again", async () => {
    const project = await runAs(
      database,
      owner.actor,
    )(createProject.execute({ key: "GONE", name: "Gone", visibility: "workspace" }))
    const doc = await runAs(
      database,
      owner.actor,
    )(createDoc.execute({ parentId: project.id as EntityId, title: "Gone notes" }))
    await runAs(
      database,
      owner.actor,
    )(saveDocContent.execute({ docId: doc.id, ydocState: jsonToState(body()) }))
    await runAs(
      database,
      owner.actor,
    )(deleteProject.execute({ projectId: project.id as ProjectId, confirm: "GONE" }))
    // As an older version left it: its text quoting the hidden title, its chunks gone.
    await database.superuser`update entities set search_text = ${`quartz ${SECRET}`} where id = ${doc.id}`
    await database.superuser`update docs set content_text = ${`quartz ${SECRET}`} where id = ${doc.id}`
    await database.superuser`delete from embeddings where entity_id = ${doc.id}`

    await runAs(
      database,
      owner.actor,
    )(restoreProject.execute({ projectId: project.id as ProjectId }))

    const [row] = await database.superuser<{ search_text: string; content_text: string }[]>`
      select e.search_text, d.content_text from entities e join docs d on d.id = e.id
      where e.id = ${doc.id}`
    expect(row?.search_text).toContain("quartz")
    expect(leaks(row)).toBe(false)
    const chunks = await database.superuser<{ text: string }[]>`
      select text from embeddings where entity_id = ${doc.id}`
    expect(chunks.length).toBeGreaterThan(0)
    expect(leaks(chunks)).toBe(false)
    const hits = await runAs(database, ana.actor)(search({ q: "quartz" }))
    expect(hits.hits.map((hit) => hit.entityId)).toContain(doc.id)
  })
})

describe("a person without access guessing ids", () => {
  // Ana cannot see the secret doc but holds its id. Whatever she writes or makes the server copy
  // for her must not take its title or alias, whoever reads it afterwards.
  const ALIAS = "KOALA"
  const guess = () =>
    rich(text("guessing "), wikilink(secret, "guess"), text(" "), mention(secret, "guess"))
  const aliased = (): JsonNode => ({
    type: "wikilink",
    attrs: { targetType: "doc", targetId: secret, anchor: null, alias: ALIAS, title: SECRET },
  })
  const stored = async (table: string, column: string, id: string) => {
    const [row] = await database.superuser.unsafe<{ value: string }[]>(
      `select ${column}::text as value from ${table} where id = $1`,
      [id],
    )
    return row?.value ?? ""
  }
  /** Stored without the hidden title or alias, reading the placeholder. */
  const expectStoredBlind = (value: string) => {
    expect(value).not.toContain(SECRET)
    expect(value).not.toContain(ALIAS)
    expect(value).not.toContain('guess"')
    expect(value).toContain("Restricted item")
  }
  const event = (description: JsonNode) =>
    createEvent.execute({
      calendarId,
      title: "Ana's",
      startsAt: new Date("2026-06-11T15:00:00Z"),
      endsAt: new Date("2026-06-11T16:00:00Z"),
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: description as never,
      attendees: [],
      reminders: [],
    })

  test("writes store a guessed target without its title or alias", async () => {
    const as = runAs(database, ana.actor)
    const task = await as(
      createTask.execute({ boardId, title: "Ana", description: guess() as never }),
    )
    expectStoredBlind(await stored("tasks", "description", task.id))
    const plain = await as(
      createTask.execute({ boardId, title: "Ana 2", description: rich(text("x")) as never }),
    )
    await as(updateTask.execute({ taskId: plain.id as TaskId, description: guess() as never }))
    expectStoredBlind(await stored("tasks", "description", plain.id))

    const comment = await as(
      createComment.execute({ taskId: task.id as TaskId, body: guess() as never }),
    )
    expectStoredBlind(await stored("comments", "body", comment.id))
    const docComment = await as(
      createDocComment.execute({ docId: notes, body: rich(text("x")) as never }),
    )
    await as(updateDocComment.execute({ commentId: docComment.id, body: guess() as never }))
    expectStoredBlind(await stored("comments", "body", docComment.id))

    const message = await as(chat.postMessage.execute({ channelId, body: guess() as never }))
    expectStoredBlind(await stored("messages", "body", message.id))
    const edited = await as(chat.postMessage.execute({ channelId, body: rich(text("x")) as never }))
    await as(chat.editMessage.execute({ messageId: edited.id, body: guess() as never }))
    expectStoredBlind(await stored("messages", "body", edited.id))

    const created = await as(event(guess()))
    expectStoredBlind(await stored("events", "description", created.eventId))
  })

  test("the personal export masks event descriptions", async () => {
    const created = await runAs(database, ana.actor)(event(rich(text("mine"))))
    // An event Ana wrote whose description holds the real title (as older versions stored it).
    await database.superuser`update events set description = ${body()} where id = ${created.eventId}`
    const bundle = await runAs(database, ana.actor)(exportMine.execute(undefined))
    const events = bundle.events as ReadonlyArray<{ readonly id: string }>
    expect(events.some((row) => row.id === created.eventId)).toBe(true)
    expect(leaks(bundle)).toBe(false)
  })

  test("a message becomes a task and a thread a doc without the hidden title", async () => {
    const root = await runAs(
      database,
      owner.actor,
    )(chat.postMessage.execute({ channelId, body: rich(text("thread "), aliased()) as never }))
    const as = runAs(database, ana.actor)
    const task = await as(chat.messageToTask.execute({ messageId: root.id, boardId }))
    expectStoredBlind(await stored("tasks", "description", task.taskId!))

    const made = await as(threadToDoc.execute({ messageId: root.id, projectId: null }))
    const docId = made.docId as DocId
    expectStoredBlind(await stored("docs", "content", docId))
    expect(await stored("docs", "content_text", docId)).not.toContain(ALIAS)
    for (const reader of [ana, owner]) {
      const exported = await runAs(database, reader.actor)(exportDoc(docId, "md", "lossless"))
      expect(exported.body).not.toContain(SECRET)
      expect(exported.body).not.toContain(ALIAS)
    }
  })

  test("a version restore keeps hidden links the doc has and blanks the ones it lost", async () => {
    const draft = await newDoc("Restore me")
    const save = (content: JsonNode) =>
      runAs(
        database,
        owner.actor,
      )(saveDocContent.execute({ docId: draft, ydocState: jsonToState(content) }))
    await save(rich(text("kept "), aliased()))
    const version = await runAs(
      database,
      owner.actor,
    )(createDocVersion.execute({ docId: draft, label: "with link" }))
    // Still linked: Ana restoring keeps the title and alias the doc holds.
    await save(rich(text("changed "), aliased()))
    await runAs(
      database,
      ana.actor,
    )(restoreDocVersion.execute({ docId: draft, versionId: version.id }))
    const restored = await stored("docs", "content", draft)
    expect(restored).toContain(SECRET)
    expect(restored).toContain(ALIAS)
    // No longer linked: the old version's link comes back without them.
    await save(rich(text("gone")))
    await runAs(
      database,
      ana.actor,
    )(restoreDocVersion.execute({ docId: draft, versionId: version.id }))
    expectStoredBlind(await stored("docs", "content", draft))
    expect(await stored("docs", "content_text", draft)).not.toContain(ALIAS)
  })

  test("the assistant reads docs and tasks masked", async () => {
    expect(leaks(await runAs(database, ana.actor)(getDocById({ docId: notes })))).toBe(false)
    expect(leaks(await runAs(database, ana.actor)(getTask({ taskId })))).toBe(false)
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

  test("editing one occurrence or the following ones keeps the series' stored titles", async () => {
    const description = rich(text("standup "), {
      type: "wikilink",
      attrs: {
        targetType: "doc",
        targetId: secret,
        anchor: null,
        alias: "the plan",
        title: SECRET,
      },
    })
    const series = await runAs(
      database,
      owner.actor,
    )(
      createEvent.execute({
        calendarId,
        title: "Standup",
        startsAt: new Date("2026-08-03T09:00:00Z"),
        endsAt: new Date("2026-08-03T09:15:00Z"),
        allDay: false,
        timezone: "UTC",
        rrule: "FREQ=DAILY;COUNT=10",
        location: "",
        description: description as never,
        attendees: [],
        reminders: [],
      }),
    )
    // Ana moves one occurrence and renames the following ones; she never touches the text.
    await runAs(
      database,
      ana.actor,
    )(
      updateEvent.execute({
        eventId: series.eventId,
        patch: {
          scope: "this",
          occurrenceStart: new Date("2026-08-04T09:00:00Z"),
          startsAt: new Date("2026-08-04T10:00:00Z"),
          endsAt: new Date("2026-08-04T10:15:00Z"),
          version: series.version,
        },
      }),
    )
    const current =
      await database.superuser`select version from entities where id = ${series.eventId}`
    await runAs(
      database,
      ana.actor,
    )(
      updateEvent.execute({
        eventId: series.eventId,
        patch: {
          scope: "following",
          occurrenceStart: new Date("2026-08-07T09:00:00Z"),
          title: "Standup (new room)",
          version: current[0]?.version as number,
        },
      }),
    )
    // The moved occurrence and the new series of the following ones, as stored for everyone.
    const rows = await database.superuser`
      select e.description from events e join entities n on n.id = e.id
      where e.id <> ${series.eventId} and e.calendar_id = ${calendarId}
        and e.starts_at >= '2026-08-04' and n.deleted_at is null`
    expect(rows.length).toBe(2)
    for (const row of rows) {
      const json = JSON.stringify(row.description)
      expect(json).toContain(SECRET)
      expect(json).toContain("the plan")
    }
  })
})
