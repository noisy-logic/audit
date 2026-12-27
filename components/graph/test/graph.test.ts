/**
 * The graph on a real server, through its routes: a doc's neighbourhood and a project's or the
 * workspace's graph with their filters, other components' items among the nodes, and saved layouts.
 * Nothing a person may not read shows up, not as a node, an edge, a tag, a count or an error that
 * differs from a missing item's.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createDoc, grantDocAccess, setDocRestricted } from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import { createFolder, setFolderRestricted } from "@audit/application/docs/folders"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, DocId, EntityId, FolderId, ProjectId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import type { Person } from "@audit/testkit/fixtures"
import { runAs } from "@audit/testkit/fixtures"
import type { Graph } from "../src/graph.ts"

setDefaultTimeout(120_000)

const BASE = "/api/components/graph"

let server: TestServer
let owner: Person
let mia: Person
let miaCookie: string

const as = (person: Person) => runAs(server.db, person.actor)
const spaceId = WORKSPACE_SPACE_ID as EntityId

const newDoc = (person: Person, title: string, parentId: EntityId = spaceId) =>
  as(person)(createDoc.execute({ parentId, title })).then((doc) => doc.id as DocId)
const newFolder = (title: string, parentId: EntityId = spaceId) =>
  as(owner)(createFolder.execute({ parentId, title })).then((folder) => folder.id as FolderId)
const save = (docId: DocId, content: ReadonlyArray<JsonNode>) =>
  as(owner)(saveDocContent.execute({ docId, ydocState: jsonToState({ type: "doc", content }) }))
const restrict = (docId: DocId) => as(owner)(setDocRestricted.execute({ docId, restricted: true }))

const text = (value: string): JsonNode => ({ type: "text", text: value })
const paragraph = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "paragraph",
  content,
})
const link = (targetId: string, title: string, targetType = "doc"): JsonNode => ({
  type: "wikilink",
  attrs: { targetType, targetId, anchor: null, alias: null, title },
})
const mention = (id: string, label: string): JsonNode => ({
  type: "mention",
  attrs: { id, type: "user", label },
})

const tag = async (entityId: string, path: string) => {
  await server.db.superuser`insert into public.tags (path) values (${path}) on conflict do nothing`
  await server.db.superuser`
    insert into public.entity_tags (entity_id, tag_id)
    select ${entityId}::uuid, id from public.tags where path = ${path}`
}

const get = (path: string, cookie = miaCookie) => server.fetch("GET", `${BASE}${path}`, cookie)

const graphFor = async (query: string, cookie = miaCookie) => {
  const response = await get(`/graph?${query}`, cookie)
  expect(response.status).toBe(200)
  return (await response.json()) as Graph
}

const ids = (graph: Graph) => graph.nodes.map((node) => node.id).toSorted()
const edgeKeys = (graph: Graph) =>
  graph.edges.map((edge) => `${edge.source}>${edge.target}:${edge.kind}`).toSorted()

beforeAll(async () => {
  server = await startTestServer({ enable: ["graph"] })
  owner = server.owner
  const member = await server.addMember("Mia")
  mia = member.person
  miaCookie = member.cookie
})

afterAll(() => server.stop())

describe("a doc's neighbourhood", () => {
  test("depth 1 and 2, people, tasks and tags, nothing Mia may not read", async () => {
    const hub = await newDoc(owner, "Hub")
    const near = await newDoc(owner, "Near")
    const far = await newDoc(owner, "Far")
    const secret = await newDoc(owner, "Secret plan")
    const behindSecret = await newDoc(owner, "Behind the secret")
    const project = await as(owner)(createProject.execute({ name: "Graph" }))
    const boardId = (await as(owner)(defaultBoardId(project.id as ProjectId))) as BoardId
    const task = await as(owner)(createTask.execute({ boardId, title: "Ship" }))

    await save(near, [paragraph(text("To "), link(hub, "Hub"), link(far, "Far"))])
    await save(hub, [paragraph(mention(mia.userId, "Mia"), link(task.id, "graph#1", "task"))])
    await save(secret, [paragraph(link(hub, "Hub"), link(behindSecret, "Behind"))])
    await restrict(secret)
    await tag(hub, "area/ops")
    await tag(far, "area/ops")
    await tag(secret, "area/secret")

    const ownerOne = await graphFor(`root=${hub}`, server.ownerCookie)
    expect(ids(ownerOne)).toEqual(
      [hub, near, secret, mia.userId, task.id, "tag:area/ops"].toSorted(),
    )

    const one = await graphFor(`root=${hub}`)
    expect(ids(one)).toEqual([hub, near, mia.userId, task.id, "tag:area/ops"].toSorted())
    expect(one.nodes.find((node) => node.id === hub)?.depth).toBe(0)
    const taskNode = one.nodes.find((node) => node.id === task.id)
    expect(taskNode).toMatchObject({ type: "task", projectId: project.id, href: "/p/graph/t/1" })
    expect(edgeKeys(one)).toEqual(
      [
        `${near}>${hub}:wikilink`,
        `${hub}>${mia.userId}:mention`,
        `${hub}>${task.id}:wikilink`,
        `${hub}>tag:area/ops:tag`,
      ].toSorted(),
    )

    // Depth 2 reaches Far through Near and through the shared tag, never through the hidden doc.
    const two = await graphFor(`root=${hub}&depth=2`)
    expect(ids(two)).toEqual([hub, near, far, mia.userId, task.id, "tag:area/ops"].toSorted())
    expect(two.nodes.find((node) => node.id === far)?.depth).toBe(2)
    const serialized = JSON.stringify(two)
    for (const hidden of [secret, behindSecret, "Secret plan", "area/secret"]) {
      expect(serialized).not.toContain(hidden)
    }

    // Types narrow the walk: only docs.
    expect(ids(await graphFor(`root=${hub}&depth=2&types=doc`))).toEqual(
      [hub, near, far].toSorted(),
    )
  })

  test("a doc shared alone in a restricted project: neither the project's name nor its slug", async () => {
    const project = await as(owner)(
      createProject.execute({ name: "Layoffs 2027", visibility: "restricted" }),
    )
    const brief = await newDoc(owner, "Brief", project.id as EntityId)
    await as(owner)(
      grantDocAccess.execute({
        docId: brief,
        principalType: "user",
        principalId: mia.userId,
        role: "viewer",
      }),
    )
    const notes = await newDoc(owner, "Shared notes")
    await save(notes, [paragraph(link(brief, "Brief"))])

    const local = await graphFor(`root=${notes}`)
    expect(local.nodes.find((node) => node.id === brief)?.href).toBe(`/docs/${brief}`)
    expect(JSON.stringify(local)).not.toMatch(/layoffs/i)
    // The owner may see the project: the same node opens at its slug.
    const owners = await graphFor(`root=${notes}`, server.ownerCookie)
    expect(owners.nodes.find((node) => node.id === brief)?.href).toBe(
      `/p/layoffs-2027/docs/${brief}`,
    )
  })

  test("folders are nodes once linked, by default, and a folder's own graph", async () => {
    const folder = await newFolder("Linked folder")
    const linking = await newDoc(owner, "Links a folder")
    await save(linking, [paragraph(link(folder, "Linked folder", "folder"))])

    const around = await graphFor(`root=${linking}`)
    expect(around.nodes.find((node) => node.id === folder)).toMatchObject({
      type: "folder",
      href: `/docs?folder=${folder}`,
    })
    expect(edgeKeys(around)).toContain(`${linking}>${folder}:wikilink`)
    expect(ids(await graphFor(`root=${folder}`))).toEqual([folder, linking].toSorted())
    expect(ids(await graphFor(`root=${linking}&types=doc`))).toEqual([linking])
    const types = (await (await get("/types")).json()) as {
      types: ReadonlyArray<string>
      defaults: { types: ReadonlyArray<string> }
    }
    expect(types.types).toEqual(expect.arrayContaining(["folder", "file"]))
    expect(types.defaults.types).toEqual(expect.arrayContaining(["folder", "file"]))
  })

  test("a root Mia may not read answers exactly like a missing one", async () => {
    const hidden = await newDoc(owner, "Hidden root")
    await restrict(hidden)
    const missing = await get(`/graph?root=01900000-0000-7000-8000-000000000000`)
    const refused = await get(`/graph?root=${hidden}`)
    expect(refused.status).toBe(404)
    expect(await refused.json()).toEqual(await missing.json())
  })
})

describe("a project's or the workspace's graph", () => {
  test("filters by folder, tag and day; a cap says truncated and never counts the hidden", async () => {
    const project = await as(owner)(createProject.execute({ name: "Global" }))
    const projectId = project.id as EntityId
    const folder = await newFolder("Folder", projectId)
    const inside = await newDoc(owner, "Inside", folder)
    const outside = await newDoc(owner, "Outside", projectId)
    const hidden = await newDoc(owner, "Hidden in project", projectId)
    await save(inside, [paragraph(link(outside, "Outside"), mention(mia.userId, "Mia"))])
    await save(hidden, [paragraph(link(outside, "Outside"))])
    await restrict(hidden)
    await tag(inside, "topic")
    await tag(hidden, "topic/sub")

    const all = await graphFor(`projectId=${projectId}`)
    expect(ids(all)).toEqual([inside, outside, mia.userId, "tag:topic"].toSorted())
    expect(all.truncated).toBe(false)
    expect(JSON.stringify(all)).not.toContain(hidden)
    expect(JSON.stringify(all)).not.toContain("topic/sub")

    expect(ids(await graphFor(`projectId=${projectId}&folder=${folder}`))).toEqual(
      [inside, mia.userId, "tag:topic"].toSorted(),
    )
    expect(ids(await graphFor(`projectId=${projectId}&tag=%23Topic&types=doc,tag`))).toEqual(
      [inside, "tag:topic"].toSorted(),
    )
    expect((await graphFor(`projectId=${projectId}&from=2999-01-01`)).nodes).toEqual([])
    const today = new Date().toISOString().slice(0, 10)
    expect(
      ids(await graphFor(`projectId=${projectId}&from=${today}&to=${today}&types=doc`)),
    ).toEqual([inside, outside].toSorted())

    const capped = await graphFor(`projectId=${projectId}&limit=2`)
    expect(capped.nodes).toHaveLength(2)
    expect(capped.truncated).toBe(true)
    // Two readable docs: a cap of two holds them all, the hidden one counts for nothing.
    expect((await graphFor(`projectId=${projectId}&types=doc&limit=2`)).truncated).toBe(false)
  })

  test("a project or folder Mia may not read answers like a missing one", async () => {
    const secretProject = await as(owner)(
      createProject.execute({ name: "Hidden", visibility: "restricted" }),
    )
    const missing = "01900000-0000-7000-8000-000000000001"
    for (const projectId of [secretProject.id, missing]) {
      expect((await get(`/graph?projectId=${projectId}`)).status).toBe(404)
    }
    const folder = await newFolder("Hidden folder")
    await as(owner)(setFolderRestricted.execute({ folderId: folder, restricted: true }))
    expect((await get(`/graph?folder=${folder}`)).status).toBe(404)
  })

  test("unknown node types and malformed filters are refused", async () => {
    const unknown = await get("/graph?types=doc,comment")
    expect(unknown.status).toBe(400)
    expect(((await unknown.json()) as { error: { field: string } }).error.field).toBe("types")
    for (const query of ["depth=3", "from=yesterday", "limit=0", "root=not-an-id"]) {
      expect((await get(`/graph?${query}`)).status).toBe(400)
    }
  })

  test("a person's settings choose the depth and whether people and tags show", async () => {
    const hub = await newDoc(owner, "Settings hub")
    const near = await newDoc(owner, "Settings near")
    const far = await newDoc(owner, "Settings far")
    await save(hub, [paragraph(link(near, "Near"), mention(mia.userId, "Mia"))])
    await save(near, [paragraph(link(far, "Far"))])
    await tag(hub, "settings")
    expect(ids(await graphFor(`root=${hub}`))).toEqual(
      [hub, near, mia.userId, "tag:settings"].toSorted(),
    )
    // Her own form, as the host's settings page saves it.
    const saved = await server.fetch("PUT", "/api/component-settings/graph/me", miaCookie, {
      values: { depth: "2", people: false, tags: false },
    })
    expect(saved.status).toBe(200)
    const types = (await (await get("/types")).json()) as {
      types: ReadonlyArray<string>
      defaults: { depth: number; types: ReadonlyArray<string> }
    }
    expect(types.types).toEqual(expect.arrayContaining(["doc", "task", "user", "tag"]))
    expect(types.defaults.depth).toBe(2)
    expect(types.defaults.types).not.toContain("user")
    expect(types.defaults.types).not.toContain("tag")
    expect(ids(await graphFor(`root=${hub}`))).toEqual([hub, near, far].toSorted())
  })
})

describe("other components' items", () => {
  test("an enabled calendar's events are nodes with their day; disabled, they are gone", async () => {
    const enable = await server.fetch(
      "POST",
      "/api/admin/components/calendar/enable",
      server.ownerCookie,
      undefined,
      await server.proof(server.ownerCookie, "components.manage"),
    )
    expect(enable.status).toBe(200)
    const made = await server.fetch("POST", "/api/components/calendar/calendars", miaCookie, {
      name: "Mia's",
      color: "#336699",
    })
    expect(made.status).toBe(201)
    const calendarId = ((await made.json()) as { id: string }).id
    const event = await server.fetch(
      "POST",
      `/api/components/calendar/calendars/${calendarId}/events`,
      miaCookie,
      {
        title: "Graph review",
        startsAt: "2099-03-01T09:00:00.000Z",
        endsAt: "2099-03-01T10:00:00.000Z",
        allDay: false,
        timezone: "UTC",
        rrule: null,
        location: "",
        description: null,
        attendees: [],
        reminders: [],
      },
    )
    expect(event.status).toBe(201)
    const eventId = ((await event.json()) as { eventId: string }).eventId
    const notes = await newDoc(mia, "Review notes")
    await as(mia)(
      saveDocContent.execute({
        docId: notes,
        ydocState: jsonToState({
          type: "doc",
          content: [paragraph(link(eventId, "Graph review", "event"))],
        }),
      }),
    )

    expect((await (await get("/types")).json()) as { types: ReadonlyArray<string> }).toMatchObject({
      types: expect.arrayContaining(["event"]),
    })
    const around = await graphFor(`root=${notes}`)
    expect(around.nodes.find((node) => node.id === eventId)).toMatchObject({
      type: "event",
      title: "Graph review",
      startsAt: "2099-03-01T09:00:00.000Z",
    })
    // Ben, who may not read Mia's calendar, sees neither the event nor that it is linked.
    const ben = await server.addMember("Ben")
    const benGraph = await graphFor(`types=doc,event`, ben.cookie)
    expect(JSON.stringify(benGraph)).not.toContain(eventId)

    const disable = await server.fetch(
      "POST",
      "/api/admin/components/calendar/disable",
      server.ownerCookie,
    )
    expect(disable.status).toBe(200)
    expect(JSON.stringify(await graphFor(`root=${notes}`))).not.toContain(eventId)
    expect((await get("/graph?types=doc,event")).status).toBe(400)
  })
})

describe("saved layouts", () => {
  test("a layout is its person's, keeps only what they may read, and tells their tabs", async () => {
    const shown = await newDoc(owner, "Shown")
    const later = await newDoc(owner, "Hidden later")
    await tag(shown, "kept")
    const created = await server.fetch("POST", `${BASE}/layouts`, miaCookie, {
      name: "My map",
      filters: { types: "doc,tag", depth: "2" },
      positions: { [shown]: [1, 2], [later]: [3, 4], "tag:kept": [5, 6], "tag:nowhere": [7, 8] },
    })
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: string }

    await restrict(later)
    const read = (await (await get(`/layouts/${id}`)).json()) as {
      name: string
      filters: Record<string, string>
      positions: Record<string, [number, number]>
    }
    expect(read.name).toBe("My map")
    expect(read.filters).toEqual({ types: "doc,tag", depth: "2" })
    expect(read.positions).toEqual({ [shown]: [1, 2], "tag:kept": [5, 6] })

    const listed = (await (await get("/layouts")).json()) as ReadonlyArray<{ id: string }>
    expect(listed.map((layout) => layout.id)).toEqual([id])

    // Someone else's layout answers like a missing one, for reading, changing and deleting.
    const ben = await server.addMember("Ben Two")
    expect((await get(`/layouts/${id}`, ben.cookie)).status).toBe(404)
    expect(
      (await server.fetch("PUT", `${BASE}/layouts/${id}`, ben.cookie, { name: "Mine" })).status,
    ).toBe(404)
    expect((await server.fetch("DELETE", `${BASE}/layouts/${id}`, ben.cookie)).status).toBe(404)
    expect((await (await get("/layouts", ben.cookie)).json()) as ReadonlyArray<unknown>).toEqual([])

    const renamed = await server.fetch("PUT", `${BASE}/layouts/${id}`, miaCookie, {
      name: "Renamed",
    })
    expect(renamed.status).toBe(200)
    expect(((await renamed.json()) as { name: string }).name).toBe("Renamed")

    for (const body of [
      { name: "", filters: {}, positions: {} },
      { name: "Bad", filters: { limit: "5" }, positions: {} },
      { name: "Bad", filters: { depth: "9" }, positions: {} },
      { name: "Bad", filters: {}, positions: { [shown]: [1] } },
    ]) {
      expect((await server.fetch("POST", `${BASE}/layouts`, miaCookie, body)).status).toBe(400)
    }

    expect((await server.fetch("DELETE", `${BASE}/layouts/${id}`, miaCookie)).status).toBe(204)
    expect((await get(`/layouts/${id}`)).status).toBe(404)
  })

  test("a project's layouts need the project", async () => {
    const secretProject = await as(owner)(
      createProject.execute({ name: "Layouts", visibility: "restricted" }),
    )
    const refused = await server.fetch("POST", `${BASE}/layouts`, miaCookie, {
      projectId: secretProject.id,
      name: "Sneaky",
      filters: {},
      positions: {},
    })
    expect(refused.status).toBe(404)
    expect((await get(`/layouts?projectId=${secretProject.id}`)).status).toBe(404)
  })
})

describe("the built-in graph's pages", () => {
  test("lead to its page with the filters it understands", async () => {
    const response = await fetch(`${server.origin}/p/engineering/graph?root=abc&evil=%3Cx%3E`, {
      redirect: "manual",
    })
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("/x/graph/?project=engineering&root=abc")
  })
})
