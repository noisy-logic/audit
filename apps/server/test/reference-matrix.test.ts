/**
 * The cross-reference matrix, built whole on the real server and checked cell by cell: every source
 * (doc, task description, task comment, chat message, event description, doc comment, a
 * component's own text) links every target (doc, heading, block, folder, file, task, project,
 * person, channel, message, event, tag) as the picker writes it and as Markdown writes it. For each
 * cell: the server records it and lists it among the target's backlinks under a readable label.
 * For each target: its live name, preview and place to open, a rename, a move and a deletion. For
 * each source: a target the reader may not see leaves nothing of itself in what the reader gets,
 * and a doc's export imports back to the same targets. What nobody promised is written in the
 * expected table with its reason; the test fails when a cell changes either way.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { createDoc, deleteDoc, moveDoc, renameDoc } from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import {
  createFolder,
  deleteFolder,
  moveFolder,
  renameFolder,
} from "@audit/application/docs/folders"
import { uploadFile } from "@audit/application/files/commands"
import { updateProfile } from "@audit/application/identity/commands"
import { deleteProject, updateProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask, deleteTask, updateTask } from "@audit/application/tasks/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { JsonNode } from "@audit/editor/json"
import { jsonToMarkdown, markdownToJson } from "@audit/editor/markdown"
import { jsonToState } from "@audit/editor/ydoc"
import { type Person, runAs } from "@audit/testkit/fixtures"
import { ROOMS_DIR, startTestServer, type TestServer } from "./rooms-world.ts"

const CALENDAR = "/api/components/calendar"
const ROOMS = "/api/components/rooms"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

let server: TestServer
let owner: Person
let ana: { readonly person: Person; readonly cookie: string }
/** The people made as targets, by id, to rename themselves. */
const people = new Map<string, Person>()

/** An answer of the app's API: status, raw text and parsed body. */
const http = async <A = Record<string, string>>(
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
) => {
  const response = await server.fetch(method, path, cookie, body)
  const text = await response.text()
  return {
    status: response.status,
    text,
    body: (response.headers.get("content-type")?.includes("json") === true
      ? JSON.parse(text)
      : null) as A,
  }
}
// Commands are given their input loosely (`as never`): the test speaks for a client, as the API would.
const asOwner = <A = unknown>(effect: unknown) =>
  runAs(server.db, owner.actor)(effect as never) as Promise<A>

const text = (value: string): JsonNode => ({ type: "text", text: value })
const rich = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [...content] }],
})
const wikilink = (
  targetType: string,
  targetId: string,
  title: string,
  anchor: string | null = null,
) => ({ type: "wikilink", attrs: { targetType, targetId, anchor, alias: null, title } }) as JsonNode
const mention = (type: string, id: string, label: string) =>
  ({ type: "mention", attrs: { id, type, label } }) as JsonNode

const TARGETS = [
  "doc",
  "heading",
  "block",
  "folder",
  "file",
  "task",
  "project",
  "person",
  "channel",
  "message",
  "event",
  "tag",
] as const
type TargetKind = (typeof TARGETS)[number]

const SOURCES = [
  "doc",
  "task description",
  "task comment",
  "chat message",
  "event description",
  "doc comment",
  "component text",
] as const
type SourceKind = (typeof SOURCES)[number]

interface Target {
  /** The entity a backlink is listed under (the doc for a heading or block); a tag's path. */
  readonly id: string
  readonly title: string
  /** The node the picker writes. */
  readonly picker: JsonNode
  /** What a person types in Markdown, or why it has no Markdown form. */
  readonly markdown: string | { readonly none: string }
}

/** The world every source links into: a project with its board, channel and calendar. */
interface Place {
  readonly projectId: string
  readonly slug: string
  readonly boardId: string
  readonly channelId: string
  readonly calendarId: string
  readonly roomId: string | null
  readonly restricted: boolean
}

const newPlace = async (name: string, visibility: "workspace" | "restricted", room = false) => {
  const project = await http<{ id: string; slug: string }>(
    server.ownerCookie,
    "POST",
    "/api/projects",
    { name, visibility },
  )
  expect(project.status).toBe(200)
  const channel = await asOwner<{ id: string }>(
    chat.createChannel.execute({
      name: `${project.body.slug}-room`,
      kind: visibility === "workspace" ? "public" : "private",
    } as never),
  )
  const calendars = await http<ReadonlyArray<{ id: string; projectId: string | null }>>(
    server.ownerCookie,
    "GET",
    `${CALENDAR}/calendars`,
  )
  let calendarId = calendars.body.find((calendar) => calendar.projectId === project.body.id)?.id
  if (calendarId === undefined) {
    const made = await http(server.ownerCookie, "POST", `${CALENDAR}/calendars`, {
      name,
      color: "#336699",
      projectId: project.body.id,
    })
    calendarId = made.body.id as string
  }
  const roomId = room
    ? ((
        await http(server.ownerCookie, "POST", `${ROOMS}/rooms`, {
          projectId: project.body.id,
          title: `${name} room`,
          seats: 4,
        })
      ).body.id as string)
    : null
  return {
    projectId: project.body.id as string,
    slug: project.body.slug as string,
    boardId: (await asOwner<string>(defaultBoardId(project.body.id as never))) as string,
    channelId: channel.id,
    calendarId,
    roomId,
    restricted: visibility === "restricted",
  } satisfies Place
}

const eventInput = (title: string, description: JsonNode | null) => ({
  title,
  startsAt: "2027-03-10T15:00:00.000Z",
  endsAt: "2027-03-10T16:00:00.000Z",
  allDay: false,
  timezone: "UTC",
  rrule: null,
  location: "",
  description,
  attendees: [],
  reminders: [],
})

const newEvent = async (place: Place, title: string, description: JsonNode | null) => {
  const answer = await http(
    server.ownerCookie,
    "POST",
    `${CALENDAR}/calendars/${place.calendarId}/events`,
    eventInput(title, description),
  )
  if (answer.status !== 201) throw new Error(`event refused: ${answer.text}`)
  return answer.body.eventId as string
}

const newDocWith = async (parentId: string, title: string, content: ReadonlyArray<JsonNode>) => {
  const doc = await asOwner<{ id: string }>(createDoc.execute({ parentId, title } as never))
  await asOwner(
    saveDocContent.execute({
      docId: doc.id,
      ydocState: jsonToState({ type: "doc", content: [...content] }),
    } as never),
  )
  return doc.id
}

/** Every target kind made in `place`, titled with `prefix`. */
const newTargets = async (place: Place, prefix: string): Promise<Record<TargetKind, Target>> => {
  const anchored = `${prefix} anchored`
  const anchoredId = await newDocWith(place.projectId, anchored, [
    { type: "heading", attrs: { level: 2, id: `${prefix}-h` }, content: [text("Goals")] },
    { type: "paragraph", attrs: { id: `${prefix}-b` }, content: [text("The block.")] },
  ])
  const docTitle = `${prefix} doc`
  const docId = await newDocWith(place.projectId, docTitle, [
    { type: "paragraph", content: [text("Body.")] },
  ])
  const folderTitle = `${prefix} folder`
  const folder = await asOwner<{ id: string }>(
    createFolder.execute({ parentId: place.projectId, title: folderTitle } as never),
  )
  const fileName = `${prefix} sheet.pdf`
  const file = await asOwner<{ id: string }>(
    uploadFile.execute({
      parentId: docId,
      name: fileName,
      content: new Blob([new TextEncoder().encode("%PDF-1.4\n")]),
    } as never),
  )
  const taskTitle = `${prefix} task`
  const task = await asOwner<{ id: string; number: number }>(
    createTask.execute({ boardId: place.boardId, title: taskTitle } as never),
  )
  const projectName = `${prefix} project`
  const project = await http<{ id: string; slug: string }>(
    server.ownerCookie,
    "POST",
    "/api/projects",
    {
      name: projectName,
      visibility: "restricted",
    },
  )
  const person = await server.addMember(`${prefix} Person`)
  people.set(person.person.userId, person.person)
  const channelName = `${prefix}-target`.toLowerCase()
  const channel = await asOwner<{ id: string }>(
    chat.createChannel.execute({
      name: channelName,
      kind: place.restricted ? "private" : "public",
    } as never),
  )
  const message = await asOwner<{ id: string }>(
    chat.postMessage.execute({
      channelId: place.channelId,
      body: rich(text(`${prefix} said this`)),
    } as never),
  )
  const eventTitle = `${prefix} event`
  const eventId = await newEvent(place, eventTitle, null)
  const tag = `matrix/${prefix.toLowerCase()}`
  return {
    doc: {
      id: docId,
      title: docTitle,
      picker: wikilink("doc", docId, docTitle),
      markdown: `[[${docTitle}]]`,
    },
    heading: {
      id: anchoredId,
      title: anchored,
      picker: wikilink("doc", anchoredId, anchored, `${prefix}-h`),
      markdown: `[[${anchored}#Goals]]`,
    },
    block: {
      id: anchoredId,
      title: anchored,
      picker: wikilink("doc", anchoredId, anchored, `^${prefix}-b`),
      markdown: `[[${anchored}#^${prefix}-b]]`,
    },
    folder: {
      id: folder.id,
      title: folderTitle,
      picker: wikilink("folder", folder.id, folderTitle),
      markdown: `[[${folderTitle}/]]`,
    },
    file: {
      id: file.id,
      title: fileName,
      picker: wikilink("file", file.id, fileName),
      markdown: `[[${fileName}]]`,
    },
    task: {
      id: task.id,
      title: taskTitle,
      picker: wikilink("task", task.id, taskTitle),
      markdown: `[[${place.slug}#${task.number}]]`,
    },
    project: {
      id: project.body.id,
      title: projectName,
      picker: wikilink("project", project.body.id, projectName),
      markdown: `[[${project.body.slug}/]]`,
    },
    person: {
      id: person.person.userId,
      title: `${prefix} Person`,
      picker: mention("user", person.person.userId, `${prefix} Person`),
      markdown: `[[@${prefix} Person]]`,
    },
    channel: {
      id: channel.id,
      title: channelName,
      picker: wikilink("channel", channel.id, channelName),
      markdown: `[[~${channelName}]]`,
    },
    message: {
      id: message.id,
      title: `${prefix} said this`,
      picker: mention("message", message.id, "message"),
      markdown: {
        none: "a message has no name to write: it is linked by the picker or its address",
      },
    },
    event: {
      id: eventId,
      title: eventTitle,
      picker: wikilink("event", eventId, eventTitle),
      markdown: `[[${eventTitle}]]`,
    },
    tag: {
      id: tag,
      title: tag,
      picker: { type: "tag", attrs: { path: tag } } as JsonNode,
      markdown: `#${tag}`,
    },
  }
}

/**
 * Writes `content` as a source of `kind` in `place` through the API, as a client does (what a
 * component resolves, such as an event's name, answers only in the server); its id, or the
 * refusal. A doc is written as Markdown: the picker's form as lossless Markdown, which keeps ids.
 */
const writeSource = async (
  kind: SourceKind,
  place: Place,
  hosts: { readonly taskId: string; readonly docId: string },
  label: string,
  content: JsonNode,
): Promise<{ readonly id: string } | { readonly refused: string }> => {
  const post = async (path: string, body: unknown, status = 200) => {
    const answer = await http<{ id?: string; docId?: string; eventId?: string; series?: string }>(
      server.ownerCookie,
      "POST",
      path,
      body,
    )
    if (answer.status !== status) return { refused: answer.text }
    const id = answer.body.id ?? answer.body.docId ?? answer.body.eventId ?? answer.body.series
    return id === undefined ? { refused: answer.text } : { id }
  }
  switch (kind) {
    case "doc":
      return post("/api/docs/import", {
        parentId: place.projectId,
        title: label,
        markdown: jsonToMarkdown(content, { mode: "lossless" }),
      })
    case "task description":
      return post(`/api/boards/${place.boardId}/tasks`, { title: label, description: content })
    case "task comment":
      return post(`/api/tasks/${hosts.taskId}/comments`, { body: content })
    case "chat message":
      return post(`/api/chat/channels/${place.channelId}/messages`, { body: content })
    case "event description":
      return post(
        `${CALENDAR}/calendars/${place.calendarId}/events`,
        eventInput(label, content),
        201,
      )
    case "doc comment":
      return post(`/api/docs/${hosts.docId}/comments`, { body: content })
    case "component text":
      return post(
        `${ROOMS}/rooms/${place.roomId}/series`,
        { title: label, day: "2027-03-10", note: content, guestId: ana.person.userId },
        201,
      )
  }
}

/** What `cookie` gets back reading `kind`'s source `id`: every answer showing it, as text. */
const readSource = async (
  cookie: string,
  kind: SourceKind,
  id: string,
  place: Place,
  hosts: { readonly taskId: string; readonly docId: string },
) => {
  const get = async (path: string) => (await http(cookie, "GET", path)).text
  switch (kind) {
    case "doc":
      return [
        await get(`/api/docs/${id}`),
        await get(`/api/docs/${id}/export/md`),
        await get(`/api/docs/${id}/export/md?mode=lossless`),
        await get(`/api/docs/${id}/export/html`),
      ].join("\n")
    case "task description":
      return get(`/api/tasks/${id}`)
    case "task comment":
      return get(`/api/tasks/${hosts.taskId}`)
    case "chat message":
      return get(`/api/chat/channels/${place.channelId}/messages`)
    case "event description":
      return get(`${CALENDAR}/events?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z`)
    case "doc comment":
      return get(`/api/docs/${hosts.docId}/comments`)
    case "component text":
      return get(`${ROOMS}/bookings?limit=100`)
  }
}

interface BacklinkItem {
  readonly sourceId: string
  readonly sourceTitle: string
}

/** The sources `id` lists as backlinks for the owner, with their labels; a tag's tagged items. */
const linkedFrom = async (kind: TargetKind, id: string): Promise<Map<string, string>> => {
  if (kind === "tag") {
    const answer = await http<ReadonlyArray<{ id: string; title: string }> | null>(
      server.ownerCookie,
      "GET",
      `/api/tags/items?path=${encodeURIComponent(id)}`,
    )
    return new Map((answer.body ?? []).map((item) => [item.id, item.title]))
  }
  const answer = await http(server.ownerCookie, "GET", `/api/entities/${id}/backlinks`)
  const groups = (answer.status === 200 ? answer.body : []) as ReadonlyArray<{
    readonly items: ReadonlyArray<BacklinkItem>
  }>
  return new Map(
    groups.flatMap((group) => group.items.map((item) => [item.sourceId, item.sourceTitle])),
  )
}

const resolve = async (cookie: string, ids: ReadonlyArray<string>) =>
  (
    await http<
      Record<
        string,
        {
          id: string
          type?: string
          title?: string
          href?: string
          projectSlug?: string
          channelId?: string
          restricted: boolean
          deleted: boolean
        }
      >
    >(cookie, "POST", "/api/entities/resolve", { ids })
  ).body

let place: Place
let hidden: Place
let hosts: { readonly taskId: string; readonly docId: string }
let targets: Record<TargetKind, Target>
/** Source ids by `source|target|form`. */
const written = new Map<string, { readonly id: string } | { readonly refused: string }>()

beforeAll(async () => {
  server = await startTestServer({ enable: ["calendar"], components: [ROOMS_DIR] })
  owner = server.owner
  ana = await server.addMember("Ana Reader")
  place = await newPlace("Matrix", "workspace", true)
  hidden = await newPlace("Hidden matrix", "restricted")
  hosts = {
    taskId: (
      await asOwner<{ id: string }>(
        createTask.execute({ boardId: place.boardId, title: "Comment host" } as never),
      )
    ).id,
    docId: await newDocWith(place.projectId, "Comment host doc", []),
  }
  targets = await newTargets(place, "Mx")
  for (const source of SOURCES) {
    for (const kind of TARGETS) {
      const target = targets[kind]
      const label = `${source} to ${kind}`
      written.set(
        `${source}|${kind}|picker`,
        await writeSource(
          source,
          place,
          hosts,
          `${label} (picker)`,
          rich(text("See "), target.picker),
        ),
      )
      if (typeof target.markdown === "string") {
        written.set(
          `${source}|${kind}|markdown`,
          await writeSource(
            source,
            place,
            hosts,
            `${label} (Markdown)`,
            markdownToJson(`See ${target.markdown}`),
          ),
        )
      }
    }
  }
}, 300_000)

afterAll(() => server?.stop())

/** `ok`, or what the cell shows instead. */
type Cell = string

const cellOf = async (
  source: SourceKind,
  kind: TargetKind,
  form: "picker" | "markdown",
): Promise<Cell> => {
  const target = targets[kind]
  if (form === "markdown" && typeof target.markdown !== "string")
    return `none: ${target.markdown.none}`
  const made = written.get(`${source}|${kind}|${form}`)!
  if ("refused" in made) return "refused"
  const listed = await linkedFrom(kind, target.id)
  const label = listed.get(made.id)
  if (label === undefined) return "no backlink"
  if (label.trim() === "" || UUID.test(label)) return `unreadable label ${JSON.stringify(label)}`
  return "ok"
}

/** Sources tags do not gather: the tag view lists docs and tasks (`/api/tags/items`). */
const UNTAGGED: ReadonlyArray<SourceKind> = [
  "task comment",
  "chat message",
  "event description",
  "doc comment",
  "component text",
]

/**
 * What a cell nobody promised shows instead of `ok`, and why:
 * - a message has no name, so no Markdown form;
 * - tags gather docs and tasks only, not comments, messages or a component's text;
 * - Rooms stores its note as the editor sends it: `[[Title]]` typed as Markdown resolves in a
 *   component's text only when the component stores it through `host.richText.store`, as the
 *   calendar does for an event's description.
 */
const expectedGap = (
  source: SourceKind,
  kind: TargetKind,
  form: "picker" | "markdown",
): Cell | undefined => {
  if (form === "markdown" && kind === "message") {
    return `none: ${(targets.message.markdown as { none: string }).none}`
  }
  if (kind === "tag" && UNTAGGED.includes(source)) return "no backlink"
  if (form === "markdown" && source === "component text") return "no backlink"
  return undefined
}

test("every source records every target, by picker and by Markdown, as a backlink with a label", async () => {
  const found: Record<string, Cell> = {}
  for (const source of SOURCES) {
    for (const kind of TARGETS) {
      for (const form of ["picker", "markdown"] as const) {
        const cell = await cellOf(source, kind, form)
        if (cell !== (expectedGap(source, kind, form) ?? "ok")) {
          found[`${source} → ${kind} (${form})`] = cell
        }
      }
    }
  }
  expect(found).toEqual({})
})

/** The kinds a reader may be kept from; every member sees every person, and tags are words. */
const GUARDED: ReadonlyArray<TargetKind> = TARGETS.filter(
  (kind) => kind !== "person" && kind !== "tag",
)

test("a target the reader may not see leaves nothing of itself in any source's answers", async () => {
  const secret = await newTargets(hidden, "Hx")
  const leaks: Record<string, string> = {}
  for (const source of SOURCES) {
    const sentinel = `Readable ${source}`
    const made = await writeSource(
      source,
      place,
      hosts,
      sentinel,
      rich(text(`${sentinel} `), ...GUARDED.map((kind) => secret[kind].picker)),
    )
    if ("refused" in made) {
      leaks[source] = `refused: ${made.refused}`
      continue
    }
    const answer = await readSource(ana.cookie, source, made.id, place, hosts)
    if (!answer.includes(sentinel)) leaks[source] = "the reader does not get the source"
    const shown = GUARDED.filter((kind) => answer.includes(secret[kind].title))
    if (shown.length > 0) leaks[source] = `shows ${shown.join(", ")}`
  }
  expect(leaks).toEqual({})

  const ids = [...new Set(GUARDED.map((kind) => secret[kind].id))]
  const refs = await resolve(ana.cookie, ids)
  for (const id of ids) expect(refs[id]).toEqual({ id, restricted: true, deleted: false })
  for (const id of ids) {
    const listed = await http(ana.cookie, "GET", `/api/entities/${id}/backlinks`)
    expect([listed.status, listed.status === 200 ? listed.body : []]).toEqual([listed.status, []])
  }
  const searched = await http(ana.cookie, "GET", `/api/search?q=${encodeURIComponent("Hx")}`)
  expect(GUARDED.filter((kind) => searched.text.includes(secret[kind].title))).toEqual([])
}, 120_000)

test("a doc's export imports back to the same targets, by id and by name", async () => {
  const lost: Record<string, string> = {}
  for (const kind of TARGETS) {
    const made = written.get(`doc|${kind}|picker`) as { id: string }
    for (const mode of ["lossless", "portable"] as const) {
      // Obsidian has no messages or people: a portable file writes a message's words and a
      // person as `@Name`, which stay text; the lossless file keeps both.
      if (mode === "portable" && (kind === "message" || kind === "person")) continue
      const markdown = (
        await http(server.ownerCookie, "GET", `/api/docs/${made.id}/export/md?mode=${mode}`)
      ).text
      const back = await http<{ id?: string; docId?: string }>(
        server.ownerCookie,
        "POST",
        "/api/docs/import",
        { parentId: place.projectId, title: `${kind} back (${mode})`, markdown },
      )
      const id = back.body.id ?? back.body.docId ?? ""
      if (!(await linkedFrom(kind, targets[kind].id)).has(id)) lost[`${kind} (${mode})`] = markdown
    }
  }
  expect(lost).toEqual({})
}, 120_000)

test("each target previews, opens where it lives and shows its live name after a rename", async () => {
  // Hover cards: a doc's start, a heading's section, one block.
  const card = async (kind: TargetKind, anchor: string | null) =>
    (
      await http(
        server.ownerCookie,
        "GET",
        `/api/docs/${targets[kind].id}/preview${anchor === null ? "" : `?anchor=${encodeURIComponent(anchor)}`}`,
      )
    ).text
  expect(await card("doc", null)).toContain("Body.")
  expect(await card("heading", "Mx-h")).toContain("Goals")
  expect(await card("block", "^Mx-b")).toContain("The block.")

  const ids = TARGETS.filter((kind) => kind !== "tag").map((kind) => targets[kind].id)
  const before = await resolve(server.ownerCookie, ids)
  const opens = (kind: TargetKind) => {
    const ref = before[targets[kind].id]!
    return {
      title: ref.title,
      href: ref.href !== undefined,
      slug: ref.projectSlug,
      channel: ref.channelId,
    }
  }
  expect(opens("task")).toMatchObject({ title: "Mx task", slug: place.slug })
  expect(opens("message")).toMatchObject({ channel: place.channelId })
  expect(opens("event")).toMatchObject({ title: "Mx event", href: true })
  for (const kind of ["doc", "folder", "file", "project", "person", "channel"] as const) {
    expect([kind, before[targets[kind].id]!.title]).toEqual([kind, targets[kind].title])
  }

  // Renames, each the way a person makes it.
  const as = runAs(server.db, owner.actor)
  await as(renameDoc.execute({ docId: targets.doc.id, title: "Mx doc renamed" } as never))
  await as(
    renameFolder.execute({ folderId: targets.folder.id, title: "Mx folder renamed" } as never),
  )
  await as(updateTask.execute({ taskId: targets.task.id, title: "Mx task renamed" } as never))
  await as(
    updateProject.execute({ projectId: targets.project.id, name: "Mx project renamed" } as never),
  )
  await runAs(
    server.db,
    people.get(targets.person.id)!.actor,
  )(updateProfile.execute({ displayName: "Mx Person renamed" } as never))
  await as(
    chat.updateChannel.execute({
      channelId: targets.channel.id,
      name: "mx-target-renamed",
    } as never),
  )
  const occurrence = (
    await http<ReadonlyArray<{ eventId: string; occurrenceStart: string; version: number }>>(
      server.ownerCookie,
      "GET",
      `${CALENDAR}/events?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z`,
    )
  ).body.find((row) => row.eventId === targets.event.id)!
  const patched = await http(
    server.ownerCookie,
    "PATCH",
    `${CALENDAR}/events/${targets.event.id}`,
    {
      scope: "all",
      occurrenceStart: occurrence.occurrenceStart,
      title: "Mx event renamed",
      version: occurrence.version,
    },
  )
  expect(patched.status).toBe(204)
  // A heading is renamed by editing its text; its id, which links hold, stays.
  await as(
    saveDocContent.execute({
      docId: targets.heading.id,
      ydocState: jsonToState({
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2, id: "Mx-h" }, content: [text("Aims")] },
          { type: "paragraph", attrs: { id: "Mx-b" }, content: [text("The block.")] },
        ],
      }),
    } as never),
  )

  const after = await resolve(server.ownerCookie, ids)
  const renamed = {
    doc: "Mx doc renamed",
    folder: "Mx folder renamed",
    task: "Mx task renamed",
    project: "Mx project renamed",
    person: "Mx Person renamed",
    channel: "mx-target-renamed",
    event: "Mx event renamed",
  } as const
  for (const [kind, title] of Object.entries(renamed)) {
    expect([kind, after[targets[kind as TargetKind].id]!.title]).toEqual([kind, title])
  }
  expect(await card("heading", "Mx-h")).toContain("Aims")
  // A doc's export writes the new names (a task by its ref and a project by its
  // address, which a rename keeps).
  for (const [kind, title] of Object.entries(renamed).filter(
    ([kind]) => kind !== "task" && kind !== "project",
  )) {
    const source = written.get(`doc|${kind}|picker`) as { id: string }
    const markdown = (await http(server.ownerCookie, "GET", `/api/docs/${source.id}/export/md`))
      .text
    expect([kind, markdown.includes(title.replace(/^~/, ""))]).toEqual([kind, true])
  }
  const heading = written.get("doc|heading|picker") as { id: string }
  expect(
    (await http(server.ownerCookie, "GET", `/api/docs/${heading.id}/export/md`)).text,
  ).toContain("#Aims")
}, 120_000)

test("a moved target keeps every link and backlink", async () => {
  const listedBefore = new Map<TargetKind, number>()
  const movable = ["doc", "heading", "block", "folder", "file", "event"] as const
  for (const kind of movable) {
    listedBefore.set(kind, (await linkedFrom(kind, targets[kind].id)).size)
  }
  const as = runAs(server.db, owner.actor)
  const elsewhere = await as(
    createFolder.execute({ parentId: WORKSPACE_SPACE_ID, title: "Mx elsewhere" } as never),
  )
  const into = (elsewhere as { id: string }).id
  // A doc carries its headings, blocks and files with it.
  await as(moveDoc.execute({ docId: targets.doc.id, parentId: into } as never))
  await as(moveDoc.execute({ docId: targets.heading.id, parentId: into } as never))
  await as(moveFolder.execute({ folderId: targets.folder.id, parentId: into } as never))
  // An event moves in time.
  const occurrence = (
    await http<ReadonlyArray<{ eventId: string; occurrenceStart: string; version: number }>>(
      server.ownerCookie,
      "GET",
      `${CALENDAR}/events?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z`,
    )
  ).body.find((row) => row.eventId === targets.event.id)!
  const moved = await http(server.ownerCookie, "PATCH", `${CALENDAR}/events/${targets.event.id}`, {
    scope: "all",
    occurrenceStart: occurrence.occurrenceStart,
    startsAt: "2027-03-12T15:00:00.000Z",
    endsAt: "2027-03-12T16:00:00.000Z",
    version: occurrence.version,
  })
  expect(moved.status).toBe(204)
  for (const kind of movable) {
    const size = (await linkedFrom(kind, targets[kind].id)).size
    expect({ kind, size }).toEqual({ kind, size: listedBefore.get(kind)! })
  }
  const refs = await resolve(server.ownerCookie, [targets.event.id])
  // Its address names the event, not the day: a link kept from before the move opens it still.
  expect(refs[targets.event.id]!.href).toBe(`/x/calendar/event/${targets.event.id}`)
  expect(await preview("Mx-h")).toContain("Aims")
}, 120_000)

const preview = async (anchor: string) =>
  (
    await http(
      server.ownerCookie,
      "GET",
      `/api/docs/${targets.heading.id}/preview?anchor=${encodeURIComponent(anchor)}`,
    )
  ).text

test("a deleted target shows as deleted, untitled, wherever it was linked", async () => {
  const as = runAs(server.db, owner.actor)
  await as(deleteDoc.execute({ docId: targets.doc.id } as never))
  await as(deleteFolder.execute({ folderId: targets.folder.id } as never))
  await as(deleteTask.execute({ taskId: targets.task.id } as never))
  await as(
    deleteProject.execute({
      projectId: targets.project.id,
      confirm: "Mx project renamed",
    } as never),
  )
  await as(chat.deleteMessage.execute({ messageId: targets.message.id } as never))
  const occurrence = (
    await http<ReadonlyArray<{ eventId: string; version: number }>>(
      server.ownerCookie,
      "GET",
      `${CALENDAR}/events?from=2027-03-01T00:00:00Z&to=2027-04-01T00:00:00Z`,
    )
  ).body.find((row) => row.eventId === targets.event.id)!
  const removed = await http(
    server.ownerCookie,
    "POST",
    `${CALENDAR}/events/${targets.event.id}/delete`,
    {
      scope: "all",
      version: occurrence.version,
    },
  )
  expect(removed.status).toBe(204)
  // A heading or block is deleted with its text: its link stays and previews nothing.
  await as(
    saveDocContent.execute({
      docId: targets.heading.id,
      ydocState: jsonToState({
        type: "doc",
        content: [{ type: "paragraph", content: [text("Gone.")] }],
      }),
    } as never),
  )
  const kinds = ["doc", "folder", "task", "project", "event"] as const
  const refs = await resolve(
    server.ownerCookie,
    kinds.map((kind) => targets[kind].id),
  )
  for (const kind of kinds) {
    expect([kind, refs[targets[kind].id]]).toEqual([
      kind,
      { id: targets[kind].id, type: expect.any(String), restricted: false, deleted: true },
    ])
  }
  // A deleted message stays in its thread as a tombstone: the link opens it there, wordless,
  // named by its channel and author.
  expect(
    (await resolve(server.ownerCookie, [targets.message.id]))[targets.message.id],
  ).toMatchObject({
    type: "message",
    title: expect.stringMatching(/^#\S+ · \S/),
    channelId: place.channelId,
    deleted: false,
  })
  expect(JSON.parse(await preview("Mx-h")).content).toBeNull()
  // The links stay in their sources, still recorded, for when the target comes back.
  const source = written.get("task description|doc|picker") as { id: string }
  expect((await http(server.ownerCookie, "GET", `/api/tasks/${source.id}`)).text).toContain(
    targets.doc.id,
  )
}, 120_000)
