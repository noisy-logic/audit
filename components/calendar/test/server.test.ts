/**
 * The calendar's rules that cross into core, on a real server with the bundled calendar enabled,
 * ported from the built-in calendar's tests: rights by project role (project calendars, deleting
 * one's own event, archived projects, links), titles a reader may not see, search, the audit log,
 * link targets, `[[` names, the feed's HTTP answers, and what the routes refuse.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { createDoc, renameDoc, setDocRestricted } from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import { exportDoc } from "@audit/application/docs/queries"
import { createTeam } from "@audit/application/identity/commands"
import {
  archiveProject,
  createProject,
  grantProjectAccess,
} from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { backlinks } from "@audit/application/references"
import { createTask } from "@audit/application/tasks/commands"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, DocId, EntityId, ProjectId } from "@audit/domain/ids"
import type { JsonNode } from "@audit/editor/json"
import { jsonToState } from "@audit/editor/ydoc"
import { type Person, runAs } from "@audit/testkit/fixtures"

setDefaultTimeout(60_000)

const BASE = "/api/components/calendar"

let server: TestServer
let owner: Person
const people: Record<string, { readonly person: Person; readonly cookie: string }> = {}

const cookieOf = (person: Person) =>
  person.userId === owner.userId
    ? server.ownerCookie
    : Object.values(people).find((entry) => entry.person.userId === person.userId)!.cookie

/**
 * The app's API as `person`; the answer's status and body. What runs the component's code (item
 * routes, names, its export section) answers only through the server.
 */
const http = async (person: Person, method: string, path: string, body?: unknown) => {
  const response = await server.fetch(method, path, cookieOf(person), body)
  const text = await response.text()
  const answer: unknown = text === "" ? null : JSON.parse(text)
  return { status: response.status, body: answer }
}

/** A calendar route as `person`. */
const call = (person: Person, method: string, path: string, body?: unknown) =>
  http(person, method, `${BASE}${path}`, body)

interface Hit {
  readonly type: string
  readonly url: string
}

const searchAs = async (person: Person, q: string, types?: string) => {
  const query = new URLSearchParams({ q, ...(types === undefined ? {} : { types }) })
  const answer = await http(person, "GET", `/api/search?${query}`)
  expect(answer.status).toBe(200)
  return (answer.body as { hits: ReadonlyArray<Hit> }).hits
}

const importMarkdown = async (title: string, markdown: string) => {
  const answer = await http(owner, "POST", "/api/docs/import", {
    parentId: WORKSPACE_SPACE_ID,
    title,
    markdown,
  })
  expect(answer.status).toBe(200)
  return answer.body as { id: string; issues: ReadonlyArray<unknown> }
}

const as = (person: Person) => runAs(server.db, person.actor)

interface Occurrence {
  readonly eventId: string
  readonly calendarId: string
  readonly title: string
  readonly occurrenceStart: string
  readonly startsAt: string
  readonly isOverride: boolean
  readonly version: number
  readonly description: unknown
  readonly links: ReadonlyArray<{
    readonly kind: string
    readonly id: string
    readonly title: string
  }>
}

const occurrencesOf = async (
  person: Person,
  from = "2026-01-01T00:00:00Z",
  to = "2026-12-31T00:00:00Z",
) => {
  const answer = await call(person, "GET", `/events?from=${from}&to=${to}`)
  expect(answer.status).toBe(200)
  return answer.body as ReadonlyArray<Occurrence>
}

const occurrenceOf = async (person: Person, eventId: string) => {
  const found = (await occurrencesOf(person)).find((o) => o.eventId === eventId)
  if (found === undefined) throw new Error("event occurrence not visible")
  return found
}

const eventBody = (overrides: Record<string, unknown> = {}) => ({
  title: "Review",
  startsAt: "2026-06-10T15:00:00.000Z",
  endsAt: "2026-06-10T16:00:00.000Z",
  allDay: false,
  timezone: "UTC",
  rrule: null,
  location: "",
  description: null,
  attendees: [],
  reminders: [],
  ...overrides,
})

const newEvent = async (person: Person, calendarId: string, overrides = {}) => {
  const answer = await call(person, "POST", `/calendars/${calendarId}/events`, eventBody(overrides))
  expect(answer.status).toBe(201)
  return (answer.body as { eventId: string }).eventId
}

const newCalendar = async (person: Person, name: string, extra: Record<string, unknown> = {}) => {
  const answer = await call(person, "POST", "/calendars", { name, color: "#336699", ...extra })
  expect(answer.status).toBe(201)
  return (answer.body as { id: string }).id
}

const newProject = async (key: string, visibility: "workspace" | "restricted" = "workspace") =>
  (await as(owner)(createProject.execute({ name: key, visibility }))).id as ProjectId

const grant = (projectId: ProjectId, person: Person, role: string) =>
  as(owner)(
    grantProjectAccess.execute({
      projectId,
      principalType: "user",
      principalId: person.userId,
      role: role as never,
    }),
  )

const boardOf = async (projectId: ProjectId) =>
  (await as(owner)(defaultBoardId(projectId))) as BoardId

const text = (value: string): JsonNode => ({ type: "text", text: value })
const wikilink = (targetId: string, title: string, alias: string | null = null): JsonNode => ({
  type: "wikilink",
  attrs: { targetType: "doc", targetId, anchor: null, alias, title },
})
const rich = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "doc",
  content: [{ type: "paragraph", content: [...content] }],
})

beforeAll(async () => {
  server = await startTestServer({ enable: ["calendar"] })
  owner = server.owner
  for (const name of ["Ana", "Mia", "Bob", "Sam"]) {
    people[name.toLowerCase()] = await server.addMember(name)
  }
}, 120_000)

afterAll(() => server?.stop())

const person = (key: string) => people[key]!.person

describe("project calendars", () => {
  let hiddenProject: ProjectId
  let hiddenCalendar: string
  let openCalendar: string

  beforeAll(async () => {
    const open = await newProject("OPEN")
    hiddenProject = await newProject("HIDE", "restricted")
    await grant(hiddenProject, person("mia"), "viewer")
    openCalendar = await newCalendar(owner, "Open cal", { projectId: open })
    hiddenCalendar = await newCalendar(owner, "Hidden cal", { projectId: hiddenProject })
  })

  test("a project calendar is listed only to the project's members", async () => {
    const idsFor = async (key: string) =>
      ((await call(person(key), "GET", "/calendars")).body as ReadonlyArray<{ id: string }>).map(
        (c) => c.id,
      )
    expect(await idsFor("mia")).toContain(hiddenCalendar)
    expect(await idsFor("sam")).not.toContain(hiddenCalendar)
    expect(await idsFor("sam")).toContain(openCalendar)
  })

  test("someone outside a project cannot make a calendar in it", async () => {
    const answer = await call(person("sam"), "POST", "/calendars", {
      name: "Nope",
      color: "#000000",
      projectId: hiddenProject,
    })
    expect(answer.status).toBe(404)
  })

  test("a calendar cannot belong to both a team and a project", async () => {
    const answer = await call(owner, "POST", "/calendars", {
      name: "Both",
      color: "#000000",
      teamId: Bun.randomUUIDv7(),
      projectId: hiddenProject,
    })
    expect(answer.status).toBe(400)
  })
})

describe("deleting events", () => {
  const roles = ["viewer", "commenter", "editor", "manager"] as const
  const byRole: Record<string, Person> = {}
  let projectId: ProjectId
  let calendarId: string

  beforeAll(async () => {
    projectId = await newProject("EVDEL", "restricted")
    calendarId = await newCalendar(owner, "Shared", { projectId })
    for (const role of roles) {
      people[role] = await server.addMember(role)
      byRole[role] = person(role)
      await grant(projectId, byRole[role], role)
    }
  })

  const create = (who: Person, rrule: string | null = null) =>
    newEvent(who, calendarId, {
      title: "Planning",
      startsAt: "2026-03-02T09:00:00.000Z",
      endsAt: "2026-03-02T10:00:00.000Z",
      rrule,
    })

  const inMarch = () => occurrencesOf(owner, "2026-03-01T00:00:00Z", "2026-04-01T00:00:00Z")

  const remove = async (who: Person, eventId: string) => {
    const target = (await inMarch()).find((o) => o.eventId === eventId)!
    const answer = await call(who, "POST", `/events/${eventId}/delete`, {
      scope: "all",
      version: target.version,
    })
    return answer.status === 204 ? "deleted" : answer.status
  }

  test("an editor deletes their own event; another's needs a manager", async () => {
    expect(await remove(byRole.editor!, await create(byRole.editor!))).toBe("deleted")
    const others = await create(owner)
    expect({
      viewer: await remove(byRole.viewer!, others),
      commenter: await remove(byRole.commenter!, others),
      editor: await remove(byRole.editor!, others),
      stranger: await remove(person("sam"), others),
      manager: await remove(byRole.manager!, others),
    }).toEqual({ viewer: 403, commenter: 403, editor: 403, stranger: 404, manager: "deleted" })
  })

  test("someone who lost the editor role no longer deletes what they made", async () => {
    people.former = await server.addMember("former")
    const former = person("former")
    await grant(projectId, former, "editor")
    const own = await create(former)
    await grant(projectId, former, "commenter")
    expect(await remove(former, own)).toBe(403)
  })

  test("a changed occurrence belongs to whoever made the series", async () => {
    /** `who` moves the second occurrence, which gives it an event row of its own. */
    const change = async (who: Person, seriesId: string) => {
      const before = await inMarch()
      const second = before.filter((o) => o.eventId === seriesId)[1]!
      const answer = await call(who, "PATCH", `/events/${seriesId}`, {
        scope: "this",
        occurrenceStart: second.occurrenceStart,
        startsAt: new Date(Date.parse(second.startsAt) + 3_600_000).toISOString(),
        version: second.version,
      })
      expect(answer.status).toBe(204)
      const known = new Set(before.map((o) => o.eventId))
      return (await inMarch()).find((o) => !known.has(o.eventId))!.eventId
    }
    const ownersSeries = await create(owner, "FREQ=WEEKLY;COUNT=3")
    expect(await remove(byRole.editor!, await change(byRole.editor!, ownersSeries))).toBe(403)
    const editorsSeries = await create(byRole.editor!, "FREQ=WEEKLY;COUNT=3")
    expect(await remove(byRole.editor!, await change(byRole.manager!, editorsSeries))).toBe(
      "deleted",
    )
  })

  test.each([
    ["a later occurrence", 1],
    ["the first occurrence", 0],
  ] as const)("changing a series from %s on does not change whose it is", async (_, index) => {
    const split = async (who: Person, seriesId: string) => {
      const before = await inMarch()
      const target = before.filter((o) => o.eventId === seriesId)[index]!
      const answer = await call(who, "PATCH", `/events/${seriesId}`, {
        scope: "following",
        occurrenceStart: target.occurrenceStart,
        title: "Renamed",
        version: target.version,
      })
      expect(answer.status).toBe(204)
      const known = new Set(before.map((o) => o.eventId))
      return (await inMarch()).find((o) => !known.has(o.eventId))!.eventId
    }
    const ownersSeries = await create(owner, "FREQ=WEEKLY;COUNT=3")
    expect(await remove(byRole.editor!, await split(byRole.editor!, ownersSeries))).toBe(403)
    const editorsSeries = await create(byRole.editor!, "FREQ=WEEKLY;COUNT=3")
    expect(await remove(byRole.editor!, await split(byRole.manager!, editorsSeries))).toBe(
      "deleted",
    )
  })
})

describe("archived projects", () => {
  test("every calendar and event write in an archived project is refused", async () => {
    const projectId = await newProject("CALARC")
    const other = await newProject("CALOK")
    const doc = (await as(owner)(createDoc.execute({ parentId: other, title: "Plan" }))).id
    const linked = (await as(owner)(createDoc.execute({ parentId: other, title: "Spec" }))).id
    const calendarId = await newCalendar(owner, "Releases", { projectId })
    const eventId = await newEvent(owner, calendarId, {
      title: "Launch",
      attendees: [{ principalType: "user", principalId: person("bob").userId }],
    })
    expect(
      (await call(owner, "POST", `/events/${eventId}/links`, { kind: "doc", targetId: linked }))
        .status,
    ).toBe(204)
    await as(owner)(archiveProject.execute({ projectId }))

    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:archived-import@test",
      "DTSTART:20260310T090000Z",
      "DTEND:20260310T100000Z",
      "SUMMARY:Imported",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n")
    const status = async (who: Person, method: string, path: string, body?: unknown) =>
      (await call(who, method, path, body)).status
    expect({
      createCalendar: await status(owner, "POST", "/calendars", {
        name: "Another",
        color: "#336699",
        projectId,
      }),
      updateCalendar: await status(owner, "PATCH", `/calendars/${calendarId}`, {
        name: "Renamed",
        version: 1,
      }),
      createEvent: await status(owner, "POST", `/calendars/${calendarId}/events`, eventBody()),
      updateEvent: await status(owner, "PATCH", `/events/${eventId}`, {
        scope: "all",
        title: "Moved",
        version: 1,
      }),
      link: await status(owner, "POST", `/events/${eventId}/links`, { kind: "doc", targetId: doc }),
      unlink: await status(owner, "POST", `/events/${eventId}/links/unlink`, {
        kind: "doc",
        targetId: linked,
      }),
      importIcs: await status(owner, "POST", `/calendars/${calendarId}/import`, { ics }),
      rsvp: await status(person("bob"), "POST", `/events/${eventId}/rsvp`, {
        response: "accepted",
      }),
      deleteEvent: await status(owner, "POST", `/events/${eventId}/delete`, {
        scope: "all",
        version: 1,
      }),
      deleteCalendar: await status(owner, "POST", `/calendars/${calendarId}/delete`),
    }).toEqual({
      createCalendar: 403,
      updateCalendar: 403,
      createEvent: 403,
      updateEvent: 403,
      link: 403,
      unlink: 403,
      importIcs: 403,
      rsvp: 403,
      deleteEvent: 403,
      deleteCalendar: 403,
    })
  })
})

describe("event links", () => {
  let openProject: ProjectId
  let lockProject: ProjectId
  let hiddenProject: ProjectId
  let openCalendar: string
  let lockCalendar: string

  beforeAll(async () => {
    openProject = await newProject("LINKS")
    lockProject = await newProject("LOCK", "restricted")
    hiddenProject = await newProject("VAULT", "restricted")
    await grant(openProject, person("mia"), "editor")
    await grant(lockProject, person("bob"), "viewer")
    openCalendar = await newCalendar(owner, "Open cal", { projectId: openProject })
    lockCalendar = await newCalendar(owner, "Lock cal", { projectId: lockProject })
  })

  const link = (who: Person, eventId: string, kind: string, targetId: string, linked = true) =>
    call(who, "POST", `/events/${eventId}/links${linked ? "" : "/unlink"}`, { kind, targetId })

  const backlinkSources = async (who: Person, entityId: string) =>
    (await as(who)(backlinks(entityId as EntityId))).flatMap((group) =>
      group.items.map((item) => item.sourceId),
    )

  const message = (channelId: string, threadRootId?: string) =>
    as(owner)(
      chat.postMessage.execute({
        channelId: channelId as never,
        body: rich(text("hi")) as never,
        ...(threadRootId === undefined ? {} : { threadRootId: threadRootId as never }),
      }),
    )

  test("a viewer cannot link anything to an event", async () => {
    const eventId = await newEvent(owner, lockCalendar)
    const task = await as(owner)(
      createTask.execute({ boardId: await boardOf(lockProject), title: "Viewer target" }),
    )
    expect((await link(person("bob"), eventId, "task", task.id)).status).toBe(403)
  })

  test("an editor links a task, a doc and a thread; occurrences and backlinks show each", async () => {
    const eventId = await newEvent(owner, openCalendar)
    const task = await as(owner)(
      createTask.execute({ boardId: await boardOf(openProject), title: "Ship calendar" }),
    )
    const doc = await as(owner)(
      createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Agenda" }),
    )
    const channel = await as(owner)(
      chat.createChannel.execute({ name: "links-room", kind: "public" }),
    )
    const root = await message(channel.id)
    for (const [kind, id] of [
      ["task", task.id],
      ["doc", doc.id],
      ["thread", root.id],
    ] as const) {
      expect((await link(person("mia"), eventId, kind, id)).status).toBe(204)
    }
    expect((await occurrenceOf(owner, eventId)).links).toEqual(
      expect.arrayContaining([
        { kind: "task", id: task.id, title: "Ship calendar" },
        { kind: "doc", id: doc.id, title: "Agenda" },
        { kind: "thread", id: root.id, title: expect.any(String) },
      ]),
    )
    expect(await backlinkSources(owner, task.id)).toContain(eventId as EntityId)

    expect((await link(person("mia"), eventId, "task", task.id, false)).status).toBe(204)
    expect((await occurrenceOf(owner, eventId)).links.map((l) => l.id)).not.toContain(task.id)
    expect(await backlinkSources(owner, task.id)).not.toContain(eventId)
  })

  test("scheduling for a task names it to a reader; a task one may not see gives nothing away", async () => {
    const task = await as(owner)(
      createTask.execute({ boardId: await boardOf(openProject), title: "Plan the launch" }),
    )
    const seen = await call(person("mia"), "GET", `/schedule/${task.id}`)
    expect(seen.status).toBe(200)
    expect(seen.body).toEqual({
      kind: "task",
      id: task.id,
      title: "Plan the launch",
      ref: expect.stringMatching(/#\d+$/),
      projectId: openProject,
    })

    const secret = await as(owner)(
      createTask.execute({ boardId: await boardOf(hiddenProject), title: "Vault plan" }),
    )
    const hidden = await call(person("bob"), "GET", `/schedule/${secret.id}`)
    const missing = await call(person("bob"), "GET", `/schedule/${crypto.randomUUID()}`)
    // The same answer as for an id that names nothing: not its title, its ref or its project.
    expect(hidden).toEqual(missing)
    expect(hidden.status).toBe(404)
    expect(JSON.stringify(hidden.body)).not.toContain("Vault")
    expect(JSON.stringify(hidden.body)).not.toContain(hiddenProject)
  })

  test("items the viewer cannot read are left out, as if never linked", async () => {
    const secret = await as(owner)(
      createTask.execute({ boardId: await boardOf(hiddenProject), title: "Top secret" }),
    )
    const eventId = await newEvent(owner, openCalendar)
    expect((await link(owner, eventId, "task", secret.id)).status).toBe(204)
    const seenByBob = await occurrenceOf(person("bob"), eventId)
    expect(seenByBob.links).toEqual([])
    expect(JSON.stringify(seenByBob)).not.toContain(secret.id)
    expect((await occurrenceOf(owner, eventId)).links.map((l) => l.id)).toEqual([secret.id])
  })

  test("linking an item one cannot read, or unlinking it, answers as a missing one and keeps the link", async () => {
    const secret = await as(owner)(
      createTask.execute({ boardId: await boardOf(hiddenProject), title: "Vault item" }),
    )
    const eventId = await newEvent(owner, openCalendar)
    expect((await link(owner, eventId, "task", secret.id)).status).toBe(204)
    const missing = "0190a000-0000-7000-8000-00000000c0de"
    for (const linked of [true, false]) {
      const hidden = await link(person("mia"), eventId, "task", secret.id, linked)
      const absent = await link(person("mia"), eventId, "task", missing, linked)
      expect(hidden).toEqual(absent)
    }
    expect((await link(person("mia"), eventId, "task", secret.id)).status).toBe(404)
    expect((await occurrenceOf(owner, eventId)).links.map((l) => l.id)).toEqual([secret.id])
  })

  test("only a thread's root can be linked, not a reply", async () => {
    const channel = await as(owner)(
      chat.createChannel.execute({ name: "replies-room", kind: "public" }),
    )
    const root = await message(channel.id)
    const reply = await message(channel.id, root.id)
    const eventId = await newEvent(owner, openCalendar)
    expect(await link(owner, eventId, "thread", reply.id)).toMatchObject({ status: 400 })
  })
})

describe("titles a reader may not see", () => {
  const SECRET = "Layoffs plan"
  const OLD = "Offsite Porto"
  let secret: DocId
  let offsite: DocId
  let calendarId: string

  const leaks = (value: unknown) => {
    const json = JSON.stringify(value)
    return json.includes(SECRET) || json.includes(OLD)
  }
  const body = () =>
    rich(text("quartz "), wikilink(secret, SECRET), text(" and "), wikilink(offsite, OLD))

  beforeAll(async () => {
    const newDoc = async (title: string) =>
      (await as(owner)(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title })))
        .id as DocId
    secret = await newDoc(SECRET)
    offsite = await newDoc(OLD)
    await as(owner)(setDocRestricted.execute({ docId: secret, restricted: true }))
    calendarId = await newCalendar(owner, "Team", { projectId: await newProject("TITLES") })
    await newEvent(owner, calendarId, { title: "Quartz review", description: body() })
    // Linked while Ana could read it; renamed and restricted afterwards.
    await as(owner)(renameDoc.execute({ docId: offsite, title: "Offsite Lisbon" }))
    await as(owner)(setDocRestricted.execute({ docId: offsite, restricted: true }))
  })

  test("an event's description keeps the id but not the title", async () => {
    const seen = (await occurrencesOf(person("ana"))).filter((o) => o.title === "Quartz review")
    expect(seen).toHaveLength(1)
    expect(leaks(seen)).toBe(false)
    expect(JSON.stringify(seen)).toContain(secret)
    const own = (await occurrencesOf(owner)).filter((o) => o.title === "Quartz review")
    expect(JSON.stringify(own)).toContain(SECRET)
  })

  test("a guessed target is stored without its title or alias", async () => {
    const guess = rich(text("guessing "), wikilink(secret, "guess", "KOALA"))
    const eventId = await newEvent(person("ana"), calendarId, {
      title: "Ana's",
      description: guess,
    })
    const [row] = await server.db.superuser`
      select description::text as value from component_calendar.events where id = ${eventId}`
    expect(row.value).not.toContain(SECRET)
    expect(row.value).not.toContain("KOALA")
    expect(row.value).not.toContain('guess"')
    expect(row.value).toContain("Restricted item")
  })

  test("the personal export masks event descriptions", async () => {
    const eventId = await newEvent(person("ana"), calendarId, {
      title: "Ana's own",
      description: rich(text("mine")),
    })
    // An event Ana wrote whose description holds the real title (as older versions stored it).
    await server.db.superuser`
      update component_calendar.events set description = ${body()} where id = ${eventId}`
    const exported = await http(person("ana"), "GET", "/api/me/export")
    expect(exported.status).toBe(200)
    const bundle = exported.body as { events: ReadonlyArray<{ id: string; description: unknown }> }
    expect(bundle.events.map((row) => row.id)).toContain(eventId)
    expect(leaks(bundle)).toBe(false)
  })

  test("editing one occurrence or the following ones keeps the series' stored titles", async () => {
    const description = rich(text("standup "), wikilink(secret, SECRET, "the plan"))
    const seriesId = await newEvent(owner, calendarId, {
      title: "Standup",
      startsAt: "2026-08-03T09:00:00.000Z",
      endsAt: "2026-08-03T09:15:00.000Z",
      rrule: "FREQ=DAILY;COUNT=10",
      description,
    })
    // Ana moves one occurrence and renames the following ones; she never touches the text.
    expect(
      (
        await call(person("ana"), "PATCH", `/events/${seriesId}`, {
          scope: "this",
          occurrenceStart: "2026-08-04T09:00:00.000Z",
          startsAt: "2026-08-04T10:00:00.000Z",
          endsAt: "2026-08-04T10:15:00.000Z",
          version: 1,
        })
      ).status,
    ).toBe(204)
    const [current] = await server.db.superuser`select version from entities where id = ${seriesId}`
    expect(
      (
        await call(person("ana"), "PATCH", `/events/${seriesId}`, {
          scope: "following",
          occurrenceStart: "2026-08-07T09:00:00.000Z",
          title: "Standup (new room)",
          version: current.version,
        })
      ).status,
    ).toBe(204)
    const rows = await server.db.superuser`
      select e.description from component_calendar.events e join entities n on n.id = e.id
      where e.id <> ${seriesId} and e.calendar_id = ${calendarId}
        and e.starts_at >= '2026-08-04' and n.deleted_at is null`
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      const json = JSON.stringify(row.description)
      expect(json).toContain(SECRET)
      expect(json).toContain("the plan")
    }
  })
})

describe("search, links and names", () => {
  let calendarId: string
  let eventId: string

  beforeAll(async () => {
    calendarId = await newCalendar(owner, "Quokkacal")
    eventId = await newEvent(owner, calendarId, {
      title: "Quokkaevent review",
      startsAt: "2026-03-01T23:30:00.000Z",
      endsAt: "2026-03-02T00:30:00.000Z",
    })
  })

  const hits = async (q: string, types: string) =>
    (await searchAs(owner, q, types)).map((hit) => [hit.type, hit.url])

  test("an event opens its own page, a calendar opens itself", async () => {
    expect(await hits("Quokkaevent", "event")).toEqual([["event", `/x/calendar/event/${eventId}`]])
    expect(await hits("Quokkacal", "calendar")).toEqual([
      ["calendar", `/x/calendar/?calendar=${calendarId}`],
    ])
  })

  test("a visible event's route carries its start; a restricted one nothing", async () => {
    const resolve = async (who: Person) =>
      (
        (await http(who, "POST", "/api/entities/resolve", { ids: [eventId] })).body as Record<
          string,
          Record<string, unknown>
        >
      )[eventId]
    expect((await resolve(owner))?.startsAt).toBe("2026-03-01T23:30:00.000Z")
    await server.db.superuser`update entities set restricted = true where id = ${eventId}`
    try {
      expect(await resolve(person("ana"))).toEqual({
        id: eventId,
        restricted: true,
        deleted: false,
      })
    } finally {
      await server.db.superuser`update entities set restricted = false where id = ${eventId}`
    }
  })

  test("a portable export names an event by its title and imports back to it", async () => {
    const kickoff = await newEvent(owner, calendarId, { title: "Kickoff" })
    const hub = await as(owner)(
      createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Hub" }),
    )
    const link: JsonNode = {
      type: "wikilink",
      attrs: {
        targetType: "event",
        targetId: kickoff,
        anchor: null,
        alias: null,
        title: "Kickoff",
      },
    }
    await as(owner)(
      saveDocContent.execute({ docId: hub.id, ydocState: jsonToState(rich(text("see "), link)) }),
    )
    const portable = await as(owner)(exportDoc(hub.id, "md", "portable"))
    expect(portable.body).toContain("[[Kickoff]]")
    const imported = await importMarkdown("Hub again", portable.body)
    expect(imported.issues).toEqual([])
    const targets = await server.db.superuser`
      select target_id from "references" where source_id = ${imported.id} and target_id is not null`
    expect(targets.map((row: { target_id: string }) => row.target_id)).toEqual([kickoff])
  })

  test("a name two series answer stays unresolved and is reported", async () => {
    await newEvent(owner, calendarId, { title: "Twinsync" })
    await newEvent(owner, calendarId, { title: "Twinsync" })
    const imported = await importMarkdown("Twins", "See [[Twinsync]].\n")
    expect(imported.issues).toEqual([{ code: "ambiguous_link", path: "", subject: "Twinsync" }])
  })

  test("deleting a calendar takes its events out of search and bins them under one time", async () => {
    const doomed = await newCalendar(owner, "Doomed")
    await newEvent(owner, doomed, {
      title: "Doomedmeeting",
      rrule: "FREQ=DAILY;COUNT=2",
      attendees: [{ principalType: "user", principalId: person("ana").userId }],
    })
    expect((await call(owner, "POST", `/calendars/${doomed}/delete`)).status).toBe(204)
    for (const who of [owner, person("ana")]) {
      expect(await searchAs(who, "Doomedmeeting")).toEqual([])
    }
    const stamps = await server.db.superuser`
      select distinct e.deleted_at from entities e
      where e.id = ${doomed}
        or e.id in (select id from component_calendar.events where calendar_id = ${doomed})`
    expect(stamps).toHaveLength(1)
    expect(stamps[0].deleted_at).not.toBeNull()
  })
})

describe("the audit log", () => {
  let projectId: ProjectId

  /** Runs `act` and returns the trail rows it wrote, oldest first. */
  const trailOf = async (act: () => Promise<unknown>) => {
    const [{ seq }] = await server.db.superuser`
      select coalesce(max(seq), 0)::int as seq from trail_events`
    await act()
    return [
      ...(await server.db.superuser`
        select action, entity_id as "entityId", entity_type as "entityType",
          project_id as "projectId", diff, meta->'details' as details
        from trail_events where seq > ${seq} and action not like 'component.item.%'
        order by seq`),
    ]
  }

  beforeAll(async () => {
    projectId = await newProject("TRAIL", "restricted")
  })

  test("a project calendar's creation names its project", async () => {
    let id = ""
    const rows = await trailOf(async () => {
      id = await newCalendar(owner, "Planning", { projectId })
    })
    expect(rows).toContainEqual(
      expect.objectContaining({
        entityId: id,
        entityType: "calendar",
        projectId,
        details: expect.objectContaining({ name: "Planning" }),
      }),
    )
  })

  test("an event change names the event and what changed, in every scope", async () => {
    const calendarId = await newCalendar(owner, "Releases", { projectId })
    const create = (overrides = {}) =>
      newEvent(owner, calendarId, {
        title: "Standup",
        startsAt: "2026-03-02T10:00:00.000Z",
        endsAt: "2026-03-02T10:30:00.000Z",
        rrule: "FREQ=WEEKLY;COUNT=4",
        ...overrides,
      })
    const change = (eventId: string, patch: Record<string, unknown>) =>
      trailOf(async () => {
        expect((await call(owner, "PATCH", `/events/${eventId}`, patch)).status).toBe(204)
      })

    const single = await create({ title: "Single", rrule: null })
    expect(await change(single, { scope: "all", title: "Renamed", version: 1 })).toEqual([
      expect.objectContaining({
        entityId: single,
        entityType: "event",
        projectId,
        details: expect.objectContaining({
          scope: "single",
          changes: { title: ["Single", "Renamed"] },
        }),
      }),
    ])

    const all = await create()
    expect(await change(all, { scope: "all", location: "Room 1", version: 1 })).toEqual([
      expect.objectContaining({
        entityId: all,
        entityType: "event",
        projectId,
        details: expect.objectContaining({
          scope: "all",
          seriesId: all,
          occurrenceStart: "2026-03-02T10:00:00.000Z",
          changes: { location: ["", "Room 1"] },
        }),
      }),
    ])

    for (const scope of ["this", "following"] as const) {
      const series = await create()
      const rows = await change(series, {
        scope,
        occurrenceStart: "2026-03-09T10:00:00.000Z",
        startsAt: "2026-03-09T11:00:00.000Z",
        endsAt: "2026-03-09T11:30:00.000Z",
        version: 1,
      })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        entityType: "event",
        projectId,
        details: {
          scope,
          seriesId: series,
          occurrenceStart: "2026-03-09T10:00:00.000Z",
          changes: {
            startsAt: ["2026-03-09T10:00:00.000Z", "2026-03-09T11:00:00.000Z"],
            endsAt: ["2026-03-09T10:30:00.000Z", "2026-03-09T11:30:00.000Z"],
          },
        },
      })
      // The change lands on a new row: the occurrence's own, or the series split off.
      expect(rows[0]!.entityId).not.toBe(series)
    }
  })

  test("an answer names the event and the response", async () => {
    const calendarId = await newCalendar(owner, "Answers", { projectId })
    const eventId = await newEvent(owner, calendarId, {
      attendees: [{ principalType: "user", principalId: owner.userId }],
    })
    const rows = await trailOf(async () => {
      expect(
        (await call(owner, "POST", `/events/${eventId}/rsvp`, { response: "accepted" })).status,
      ).toBe(204)
    })
    expect(rows).toEqual([
      expect.objectContaining({
        entityId: eventId,
        entityType: "event",
        projectId,
        details: expect.objectContaining({ response: "accepted" }),
      }),
    ])
  })

  test("an import names the calendar and how many events it held", async () => {
    const calendarId = await newCalendar(owner, "Imports", { projectId })
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//test//EN",
      "BEGIN:VEVENT",
      "UID:trail-1@test",
      "DTSTAMP:20260301T000000Z",
      "DTSTART:20260310T100000Z",
      "DTEND:20260310T110000Z",
      "SUMMARY:Imported",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n")
    const rows = await trailOf(async () => {
      expect((await call(owner, "POST", `/calendars/${calendarId}/import`, { ics })).status).toBe(
        200,
      )
    })
    expect(rows).toEqual([
      expect.objectContaining({
        entityId: calendarId,
        entityType: "calendar",
        projectId,
        details: expect.objectContaining({ imported: 1 }),
      }),
    ])
  })

  test("listing calendars and events and serving the feed write nothing", async () => {
    const feed = (await call(owner, "POST", "/feed")).body as { url: string }
    const rows = await trailOf(async () => {
      await call(owner, "GET", "/calendars")
      await occurrencesOf(owner)
      expect((await fetch(`${server.origin}${feed.url}`)).status).toBe(200)
    })
    expect(rows).toEqual([])
  })
})

describe("the feed's address", () => {
  const regenerate = async (headers: Record<string, string> = {}) => {
    const response = await server.fetch(
      "POST",
      `${BASE}/feed`,
      server.ownerCookie,
      undefined,
      headers,
    )
    expect(response.status).toBe(200)
    return ((await response.json()) as { url: string }).url
  }

  test("a turned-off feed answers 404 until a new address is made", async () => {
    const before = await regenerate()
    expect((await fetch(`${server.origin}${before}`)).status).toBe(200)
    expect((await call(owner, "POST", "/feed/disable")).status).toBe(204)
    const gone = await fetch(`${server.origin}${before}`)
    expect(gone.status).toBe(404)
    expect(await gone.text()).toBe("Not found")
    const after = await regenerate()
    expect(after).not.toBe(before)
    expect((await fetch(`${server.origin}${after}`)).status).toBe(200)
    expect((await fetch(`${server.origin}${before}`)).status).toBe(404)
  })

  test("a feed is never stored by a shared or browser cache", async () => {
    const response = await fetch(`${server.origin}${await regenerate()}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("private, no-store")
  })

  test("an Idempotency-Key never stores the feed token, and a retry makes a fresh address", async () => {
    const key = { "idempotency-key": "ical-retry-1" }
    const first = await regenerate(key)
    const retry = await regenerate(key)
    expect(retry).not.toBe(first)
    expect((await fetch(`${server.origin}${retry}`)).status).toBe(200)
    const token = first.slice("/ical/".length, -".ics".length)
    const stored = await server.db.superuser`
      select count(*)::int as n from idempotency_keys where result::text like ${`%${token}%`}`
    expect(stored[0]?.n).toBe(0)
    const keys = await server.db.superuser`
      select count(*)::int as n from idempotency_keys where key = ${key["idempotency-key"]}`
    expect(keys[0]?.n).toBe(0)
  })
})

describe("the built-in calendar's pages", () => {
  test("lead to its page with the project, in any script, and only what it understands", async () => {
    const leadsTo = async (path: string) => {
      const response = await fetch(`${server.origin}${path}`, { redirect: "manual" })
      expect(response.status).toBe(302)
      const to = new URL(response.headers.get("location") ?? "", server.origin)
      return { path: to.pathname, query: Object.fromEntries(to.searchParams) }
    }
    expect(await leadsTo("/p/engineering/calendar?date=2027-01-04&evil=%3Cx%3E")).toEqual({
      path: "/x/calendar/",
      query: { project: "engineering", date: "2027-01-04" },
    })
    for (const project of ["são-paulo", "финансы", "財務", "वित्त"].map((name) => name.normalize()))
      expect(await leadsTo(`/p/${encodeURIComponent(project)}/calendar`)).toEqual({
        path: "/x/calendar/",
        query: { project },
      })
  })
})

describe("what the routes refuse", () => {
  let calendarId: string

  beforeAll(async () => {
    calendarId = await newCalendar(owner, "Refusals")
  })

  test("a window longer than a year", async () => {
    const answer = await call(
      owner,
      "GET",
      "/events?from=2026-01-01T00:00:00Z&to=2036-01-01T00:00:00Z",
    )
    expect(answer).toMatchObject({ status: 400, body: { error: { field: "to" } } })
  })

  test("a malformed attendee id", async () => {
    const answer = await call(
      owner,
      "POST",
      `/calendars/${calendarId}/events`,
      eventBody({ attendees: [{ principalType: "user", principalId: "not-a-uuid" }] }),
    )
    expect(answer.status).toBe(400)
  })

  test("attendees naming no active member or invitable team, alike", async () => {
    const team = await as(owner)(createTeam.execute({ name: "Design", slug: "design" }))
    const project = await newProject("OTHER")
    const [projectTeam] = await server.db.superuser`
      select id from teams where project_id = ${project}`
    const invite = async (principalType: string, principalId: string) =>
      (
        await call(
          owner,
          "POST",
          `/calendars/${calendarId}/events`,
          eventBody({ attendees: [{ principalType, principalId }] }),
        )
      ).status
    const missing = "0190a000-0000-7000-8000-00000000beef"
    expect({
      missingPerson: await invite("user", missing),
      missingTeam: await invite("team", missing),
      otherProjectsTeam: await invite("team", projectTeam.id),
      team: await invite("team", team),
      person: await invite("user", person("bob").userId),
    }).toEqual({
      missingPerson: 400,
      missingTeam: 400,
      otherProjectsTeam: 400,
      team: 201,
      person: 201,
    })
  })

  test("a description the editor's schema refuses", async () => {
    const eventId = await newEvent(owner, calendarId, { title: "Solo" })
    const answer = await call(owner, "PATCH", `/events/${eventId}`, {
      scope: "all",
      description: { type: "rawHtml", attrs: {} },
      version: 1,
    })
    expect(answer.status).toBe(400)
  })
})
