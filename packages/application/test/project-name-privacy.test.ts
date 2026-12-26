/**
 * A project's name can be confidential, and its slug is made from it. Someone who may only know
 * that a restricted project exists (Dora, who was shared one doc in it, or Finn, who was in it and
 * left) gets neither, whichever way they ask: one test per way out.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { findTaskByRef, listProjectsFor } from "@audit/application/components/services"
import { createDoc, grantDocAccess } from "@audit/application/docs/commands"
import { createDocComment } from "@audit/application/docs/comments"
import { saveDocContent } from "@audit/application/docs/content"
import { readEmbeds } from "@audit/application/docs/embeds"
import { graph } from "@audit/application/graph/queries"
import { deliverNotification } from "@audit/application/notifications/deliver"
import { myNotifications } from "@audit/application/notifications/queries"
import { buildPersonalExport } from "@audit/application/people/export"
import {
  createProject,
  deleteProject,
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
import { createTask } from "@audit/application/tasks/commands"
import { boardPage } from "@audit/application/tasks/queries"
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
        yield* Stream.runForEach(stream, (event) => Effect.sync(() => events.push(event)))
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

  test("mentions, the graph and tags: the doc without its project's slug", async () => {
    const local = await as(dora)(graph({ root: notesId }))
    expect(local.nodes.map((node) => node.id)).toContain(briefId)
    expect(json(local)).not.toMatch(SECRET)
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
