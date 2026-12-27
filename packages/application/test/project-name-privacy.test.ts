/**
 * A project's name can be confidential, and its slug is made from it. Someone who may only know
 * that a restricted project exists (Dora, who was shared one doc in it, or Finn, who was in it and
 * left) gets neither, whichever way they ask: one test per way out.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Authz } from "@audit/application/authz"
import {
  dueTasksFor,
  findTaskByRef,
  getTask,
  listProjectsFor,
} from "@audit/application/components/services"
import { createDoc, grantDocAccess, renameDoc } from "@audit/application/docs/commands"
import { createDocComment } from "@audit/application/docs/comments"
import { saveDocContent } from "@audit/application/docs/content"
import { exportDoc, getDoc } from "@audit/application/docs/queries"
import { readEmbeds } from "@audit/application/docs/embeds"
import { deliverNotification } from "@audit/application/notifications/deliver"
import { myNotifications } from "@audit/application/notifications/queries"
import { buildPersonalExport } from "@audit/application/people/export"
import {
  createProject,
  deleteProject,
  grantBoardAccess,
  grantProjectAccess,
  revokeProjectAccess,
  updateProject,
} from "@audit/application/projects/commands"
import { defaultBoardId, projectSummary } from "@audit/application/projects/read"
import { projectAt } from "@audit/application/projects/slugs"
import { resolveEntities } from "@audit/application/references"
import * as roles from "@audit/application/roles/commands"
import { quick, search, switchDocs } from "@audit/application/search/queries"
import { EventBus } from "@audit/application/shared/event-bus"
import { taggedItems } from "@audit/application/tags/tags"
import { createTask, linkTask, updateTask } from "@audit/application/tasks/commands"
import {
  boardCard,
  boardPage,
  boardView,
  myTasksView,
  subtasksOf,
  taskDetail,
} from "@audit/application/tasks/queries"
import { listTrail } from "@audit/application/trail-queries"
import type { DomainEvent } from "@audit/domain/events"
import type { BoardId, DocId, EntityId, ProjectId, TaskId, UserId } from "@audit/domain/ids"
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
import { Effect, Exit, Fiber, Stream } from "effect"

/** What nobody outside the project may read: both names and both slugs. */
const SECRET = /layoffs/i

let database: TestDatabase
let owner: Person
/** Shared the doc "Brief" inside the project; holds no role on the project. */
let dora: Person
/** Was an editor of the project, assigned a task, and lost access. */
let finn: Person
/** Still an editor of the project. */
let mo: Person
let projectId: ProjectId
let briefId: DocId
let notesId: DocId
let taskId: TaskId
let events: Array<DomainEvent>
let listening: Fiber.Fiber<unknown, unknown>
/** Told of every event as it arrives. */
let onEvent: (event: DomainEvent) => void = () => {}

const text = (value: string): JsonNode => ({ type: "text", text: value })
const paragraph = (...content: ReadonlyArray<JsonNode>): JsonNode => ({
  type: "paragraph",
  content,
})
const wikilink = (targetId: string, title: string, targetType = "doc"): JsonNode => ({
  type: "wikilink",
  attrs: { targetType, targetId, anchor: null, alias: null, title },
})
const mentionOf = (person: Person, label: string): JsonNode => ({
  type: "mention",
  attrs: { id: person.userId, type: "user", label },
})

const as = (person: Person) => runAs(database, person.actor)
const json = (value: unknown) => JSON.stringify(value)

/** Fails with whatever error the effect failed with, as its JSON. */
const failure = async (exit: Exit.Exit<unknown, unknown>) => {
  expect(Exit.isFailure(exit)).toBe(true)
  return Exit.isFailure(exit) ? json(exit.cause) : ""
}

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  dora = await addPerson(database, owner, "Dora", "member")
  finn = await addPerson(database, owner, "Finn", "member")
  mo = await addPerson(database, owner, "Mo", "member")

  // Every event published from here on, to whichever subscriber.
  events = []
  const subscribed = Promise.withResolvers<void>()
  listening = database.runtime.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        const stream = yield* (yield* EventBus).subscribe
        subscribed.resolve()
        yield* Stream.runForEach(stream, (event) =>
          Effect.sync(() => {
            events.push(event)
            onEvent(event)
          }),
        )
      }),
    ),
  )
  await subscribed.promise

  const project = await as(owner)(
    createProject.execute({ name: "Layoffs 2027", visibility: "restricted" }),
  )
  projectId = project.id as ProjectId
  for (const person of [finn, mo]) {
    await as(owner)(
      grantProjectAccess.execute({
        projectId,
        principalType: "user",
        principalId: person.userId,
        role: "editor",
      }),
    )
  }
  const boardId = (await as(owner)(defaultBoardId(projectId))) as BoardId
  const task = await as(owner)(
    createTask.execute({
      boardId,
      title: "Severance",
      assignees: [finn.userId as UserId, mo.userId as UserId],
    }),
  )
  taskId = task.id as TaskId
  briefId = (await as(owner)(createDoc.execute({ parentId: projectId, title: "Brief" })))
    .id as DocId
  await as(owner)(
    grantDocAccess.execute({
      docId: briefId,
      principalType: "user",
      principalId: dora.userId,
      role: "commenter",
    }),
  )
  await as(owner)(
    createDocComment.execute({
      docId: briefId,
      body: { type: "doc", content: [paragraph(mentionOf(dora, "Dora"), text(" read this"))] },
    }),
  )
  // A workspace doc Dora can read, linking into the project.
  const open = await as(owner)(createProject.execute({ name: "Open" }))
  notesId = (await as(owner)(createDoc.execute({ parentId: open.id as ProjectId, title: "Notes" })))
    .id as DocId
  await as(owner)(
    saveDocContent.execute({
      docId: notesId,
      ydocState: jsonToState({
        type: "doc",
        content: [paragraph(wikilink(briefId, "Brief"), wikilink(taskId, "Severance", "task"))],
      }),
    }),
  )
  await as(owner)(
    revokeProjectAccess.execute({ projectId, principalType: "user", principalId: finn.userId }),
  )
  await as(owner)(updateProject.execute({ projectId, name: "Layoffs 2028" }))
})

afterAll(async () => {
  await database.runtime.runPromise(Fiber.interrupt(listening))
  await database.drop()
})

describe("someone who may only know that a restricted project exists", () => {
  test("summaries and addresses: no name, no slug; the old and the new address answer as unknown", async () => {
    expect(await as(dora)(projectSummary(projectId))).toMatchObject({
      metadataOnly: true,
      name: null,
      slug: null,
    })
    for (const address of ["layoffs-2027", "layoffs-2028"]) {
      const exit = await exitAs(database, dora.actor)(projectAt(address))
      // The error names what was asked, never where it leads.
      expect(await failure(exit)).not.toContain(address === "layoffs-2027" ? "2028" : "2027")
      const page = await exitAs(database, dora.actor)(boardPage(address, {}))
      expect(Exit.isFailure(page)).toBe(true)
    }
  })

  test("search: no project hit, the doc without its project's slug, a task ref finds nothing", async () => {
    const found = await as(dora)(search({ q: "Layoffs" }))
    expect(found.hits.map((hit) => hit.type)).not.toContain("project")
    expect(json(found)).not.toMatch(SECRET)
    expect(await as(dora)(quick({ q: "layoffs-2028#1" }))).toEqual([])
    const switched = await as(dora)(switchDocs({ q: "Brief" }))
    expect(switched.map((hit) => hit.docId)).toContain(briefId)
    expect(json(switched)).not.toMatch(SECRET)
    expect(switched.find((hit) => hit.docId === briefId)?.projectSlug).toBeNull()
  })

  test("references and embeds: the doc opens by its id, the task keeps its place without a name", async () => {
    const refs = await as(dora)(resolveEntities([briefId, taskId as EntityId]))
    expect(refs[briefId]).toMatchObject({ restricted: false, href: `/docs/${briefId}` })
    expect(refs[taskId]?.restricted).toBe(true)
    expect(json(refs)).not.toMatch(SECRET)
    const embeds = await as(dora)(
      readEmbeds([
        { targetId: briefId, anchor: null },
        { targetId: taskId as EntityId, anchor: null },
      ]),
    )
    expect(json(embeds)).not.toMatch(SECRET)
  })

  test("tags: the doc without its project's slug", async () => {
    await database.superuser`insert into tags (path) values ('budget') on conflict do nothing`
    await database.superuser`
      insert into entity_tags (entity_id, tag_id)
      select ${briefId}::uuid, id from tags where path = 'budget'`
    const tagged = await as(dora)(taggedItems({ path: "budget" }))
    expect(tagged.map((item) => item.id)).toContain(briefId)
    expect(json(tagged)).not.toMatch(SECRET)
  })

  test("notifications: the inbox names a task only to who may see its project, by its current name", async () => {
    const doras = await as(dora)(myNotifications(false))
    expect(doras.some((item) => item.kind === "mention")).toBe(true)
    expect(json(doras)).not.toMatch(SECRET)
    const finns = await as(finn)(myNotifications(false))
    expect(json(finns)).not.toMatch(SECRET)
    const mos = await as(mo)(myNotifications(false))
    const assigned = mos.find((item) => item.entityId === taskId)
    expect(assigned?.payload).toMatchObject({ ref: "layoffs-2028#1", title: "Severance" })
  })

  test("notification delivery: by email the current name to a member, nothing to who left", async () => {
    const stored = await database.superuser<Array<{ id: string; user_id: string }>>`
      select id, user_id from notifications where entity_id = ${taskId} and kind = 'task_assigned'`
    const sentBefore = database.mail.length
    for (const row of stored) {
      await runAs(
        database,
        system,
      )(deliverNotification({ notificationId: row.id, channel: "email" }))
    }
    const sent = database.mail.slice(sentBefore)
    expect(sent.map((mail) => mail.to)).toEqual(["mo@example.test"])
    expect(sent[0]?.text).toContain("layoffs-2028#1 Severance")
  })

  test("live events: nothing published names the project", () => {
    expect(events.some((event) => event._tag === "ProjectChanged")).toBe(true)
    expect(json(events)).not.toMatch(SECRET)
  })

  test("personal export: neither name nor slug", async () => {
    for (const person of [dora, finn]) {
      expect(json(await as(person)(buildPersonalExport(person.userId as UserId)))).not.toMatch(
        SECRET,
      )
    }
  })

  test("audit log: a reader of the trail sees no entry naming the project", async () => {
    const roleId = await as(owner)(
      roles.createRole.execute({ name: "Auditor", permissions: ["trail.read"] }),
    )
    await as(owner)(roles.assignRole.execute({ roleId, userId: dora.userId as UserId }))
    const page = await as(dora)(listTrail({ limit: 200 }))
    expect(page.events.some((event) => event.entityId === briefId)).toBe(true)
    expect(json(page)).not.toMatch(SECRET)
  })

  test("errors: deleting, and a project of the same name, never say the name", async () => {
    const denied = await exitAs(
      database,
      dora.actor,
    )(deleteProject.execute({ projectId, confirm: "Layoffs" }))
    expect(await failure(denied)).not.toMatch(SECRET)
    // Taking the next number is the documented hint (docs/security.md).
    const twin = await as(dora)(createProject.execute({ name: "Layoffs 2028" }))
    expect(twin.slug).toBe("layoffs-2028-2")
  })

  test("component SDK: no project, and a ref finds no task", async () => {
    const listed = await as(dora)(listProjectsFor)
    expect(listed.map((project) => project.id)).not.toContain(projectId)
    expect(json(listed)).not.toContain('layoffs-2028"')
    expect(await as(dora)(findTaskByRef("layoffs-2028#1"))).toBeNull()
  })
})

/**
 * Who may read a board, a task or a doc of a restricted project without seeing the project reads
 * them without its name: `#2` in a "Private project", opened by id. The server decides, in
 * `projectSlugFor`, for every answer: lists, single items and what follows a live event.
 */
describe("a board, a task or a doc shared alone", () => {
  /** Viewer of the project's board, not of the project. */
  let bea: Person
  /** Holds a grant on the task "Payroll" alone. */
  let tia: Person
  let boardId: BoardId
  /** `#2`, a subtask of "Severance" (`#1`) that relates to it. */
  let payrollId: TaskId
  const DUE = new Date("2027-03-01T00:00:00Z")

  /**
   * Events published from `change` on, as the realtime fan-out passes them on, once one tagged
   * `tag` arrived (they reach the subscriber after the command returns).
   */
  const eventsOf = async (tag: DomainEvent["_tag"], change: () => Promise<unknown>) => {
    const from = events.length
    const arrived = Promise.withResolvers<void>()
    onEvent = (event) => {
      if (event._tag === tag) arrived.resolve()
    }
    await change()
    await arrived.promise
    onEvent = () => {}
    return events.slice(from)
  }

  /** A card as nobody outside the project may read it: the number, no slug, no ref. */
  const nameless = { number: 2, projectSlug: null, ref: null }

  beforeAll(async () => {
    bea = await addPerson(database, owner, "Bea", "member")
    tia = await addPerson(database, owner, "Tia", "member")
    boardId = (await as(owner)(defaultBoardId(projectId))) as BoardId
    await as(owner)(
      grantBoardAccess.execute({
        boardId,
        principalType: "user",
        principalId: bea.userId,
        role: "viewer",
      }),
    )
    payrollId = (
      await as(owner)(
        createTask.execute({ boardId, title: "Payroll", parentId: taskId, dueAt: DUE }),
      )
    ).id as TaskId
    await as(owner)(linkTask.execute({ taskId: payrollId, targetId: taskId, kind: "relates" }))
    // No command shares a single task; the grant is what one would leave.
    await database.superuser`
      insert into access_entries (resource_id, principal_type, principal_id, role, granted_by)
      values (${payrollId}, 'user', ${tia.userId}, 'viewer', ${owner.userId})`
    await runAs(
      database,
      system,
    )(Effect.flatMap(Authz, (authz) => authz.rebuild({ containerId: payrollId as EntityId })))
    await database.superuser`
      insert into task_assignees (task_id, user_id)
      values (${payrollId}, ${bea.userId}), (${payrollId}, ${tia.userId})`
  })

  test("board shared alone, list: the board's cards name no project", async () => {
    const view = await as(bea)(boardView(boardId, {}))
    const cards = view.columns.flatMap((column) => column.tasks)
    expect(cards.find((card) => card.id === payrollId)).toMatchObject(nameless)
    expect(cards.find((card) => card.id === taskId)).toMatchObject({
      number: 1,
      projectSlug: null,
      ref: null,
    })
    expect(json(view)).not.toMatch(SECRET)
    const mine = await as(bea)(myTasksView({ assigneeId: bea.userId as UserId }))
    const mineCards = mine.categories.flatMap((category) => category.tasks)
    expect(mineCards.find((card) => card.id === payrollId)).toMatchObject(nameless)
    expect(json(mine)).not.toMatch(SECRET)
    expect(json(await as(bea)(subtasksOf(taskId)))).not.toMatch(SECRET)
    const due = await as(bea)(dueTasksFor({ from: DUE, to: new Date("2027-03-02T00:00:00Z") }))
    expect(due.find((task) => task.id === payrollId)?.ref).toBeNull()
    const exported = await as(bea)(buildPersonalExport(bea.userId as UserId))
    expect(json(exported)).not.toMatch(SECRET)
  })

  test("board shared alone, single item: the task, its parent and relations name no project", async () => {
    const detail = await as(bea)(taskDetail(payrollId))
    expect(detail).toMatchObject({ ...nameless, parentId: taskId })
    expect(detail.relations).toEqual([
      expect.objectContaining({ targetId: taskId, number: 1, projectSlug: null, ref: null }),
    ])
    expect(json(detail)).not.toMatch(SECRET)
    expect(await as(bea)(getTask(payrollId))).toMatchObject({ number: 2, ref: null })
    expect(await as(bea)(findTaskByRef("layoffs-2028#2"))).toBeNull()
  })

  test("board shared alone, live event: the event and the card it reloads name no project", async () => {
    const published = await eventsOf("TaskChanged", () =>
      as(owner)(updateTask.execute({ taskId: payrollId, title: "Payroll run" })),
    )
    expect(published.some((event) => event._tag === "TaskChanged")).toBe(true)
    expect(json(published)).not.toMatch(SECRET)
    const reloaded = await as(bea)(boardCard(boardId, payrollId, {}))
    expect(reloaded.card).toMatchObject(nameless)
    expect(json(reloaded)).not.toMatch(SECRET)
  })

  test("task shared alone, list: My tasks and the calendar name no project", async () => {
    const mine = await as(tia)(myTasksView({ assigneeId: tia.userId as UserId }))
    const mineCards = mine.categories.flatMap((category) => category.tasks)
    expect(mineCards.map((card) => card.id)).toEqual([payrollId])
    expect(mineCards[0]).toMatchObject(nameless)
    expect(json(mine)).not.toMatch(SECRET)
    const due = await as(tia)(dueTasksFor({ from: DUE, to: new Date("2027-03-02T00:00:00Z") }))
    expect(due.map((task) => task.ref)).toEqual([null])
    const exported = await as(tia)(buildPersonalExport(tia.userId as UserId))
    expect(json(exported)).not.toMatch(SECRET)
  })

  test("task shared alone, single item: by id, with no parent's or relation's name", async () => {
    const detail = await as(tia)(taskDetail(payrollId))
    expect(detail).toMatchObject(nameless)
    // The parent and the related task are not Tia's to read: they are left out.
    expect(detail.relations).toEqual([])
    expect(json(detail)).not.toMatch(SECRET)
    expect(await as(tia)(getTask(payrollId))).toMatchObject({ number: 2, ref: null })
    const refs = await as(tia)(resolveEntities([payrollId as EntityId]))
    expect(refs[payrollId]).toMatchObject({ restricted: false, href: `/t/${payrollId}` })
    expect(json(refs)).not.toMatch(SECRET)
  })

  test("task shared alone, live event: the event and the task it reloads name no project", async () => {
    const published = await eventsOf("TaskChanged", () =>
      as(owner)(updateTask.execute({ taskId: payrollId, priority: "high" })),
    )
    expect(published.some((event) => event._tag === "TaskChanged")).toBe(true)
    expect(json(published)).not.toMatch(SECRET)
    expect(await as(tia)(taskDetail(payrollId))).toMatchObject({ ...nameless, priority: "high" })
  })

  test("doc shared alone, list: the doc switcher and search name no project", async () => {
    const switched = await as(dora)(switchDocs({ q: "Brief" }))
    expect(switched.find((hit) => hit.docId === briefId)?.projectSlug).toBeNull()
    expect(json(switched)).not.toMatch(SECRET)
    expect(json(await as(dora)(search({ q: "Brief" })))).not.toMatch(SECRET)
  })

  test("doc shared alone, single item: the doc and its Markdown name no project", async () => {
    expect(json(await as(dora)(getDoc(briefId)))).not.toMatch(SECRET)
    expect(json(await as(dora)(exportDoc(briefId, "md")))).not.toMatch(SECRET)
  })

  test("doc shared alone, live event: the event and the doc it reloads name no project", async () => {
    const published = await eventsOf("DocChanged", () =>
      as(owner)(renameDoc.execute({ docId: briefId, title: "Brief v2" })),
    )
    expect(published.some((event) => event._tag === "DocChanged")).toBe(true)
    expect(json(published)).not.toMatch(SECRET)
    expect(json(await as(dora)(getDoc(briefId)))).not.toMatch(SECRET)
  })
})
