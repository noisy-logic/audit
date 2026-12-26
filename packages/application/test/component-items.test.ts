/**
 * A component's item types through core's seams, with a fake component `test`: its items open
 * where its resolver says, search indexes the text it gives, external references keep only a key
 * and a URL, its notification kinds need registering, and all of it hides while the component is
 * installed but not enabled.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  ItemResolvers,
  registerComponentItemTypes,
  registerComponentNotificationKinds,
} from "@audit/application/items"
import { sendComponentNotification } from "@audit/application/components/host"
import { myNotifications } from "@audit/application/notifications/queries"
import { createProject } from "@audit/application/projects/commands"
import {
  externalBacklinks,
  resolveEntities,
  syncExternalReferences,
} from "@audit/application/references"
import { indexItems, reindexSearch } from "@audit/application/search/reindex"
import { search } from "@audit/application/search/queries"
import { CommandScope } from "@audit/application/trail"
import type { ComponentId } from "@audit/domain/components/manifest"
import type { EntityId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import {
  addPerson,
  exitAs,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"
import { Cause, Effect, Exit, Option } from "effect"

let database: TestDatabase
let owner: Person
let member: Person
let open: EntityId
let hidden: EntityId
/** What the fake component's indexer says each note holds. */
const texts = new Map<string, string>()

const insertNote = async (projectId: string, restricted: boolean) => {
  const [row] = await database.superuser<{ id: EntityId }[]>`
    insert into entities (type, title, parent_id, project_id, restricted)
    values ('test:note', 'Stored title', ${projectId}, ${projectId}, ${restricted}) returning id`
  return row!.id
}

const setStatus = (status: "enabled" | "disabled") =>
  database.superuser`
    insert into components (id, version, name, manifest, package, sha256, size, status, source)
    values ('test', '1.0.0', 'Test', '{}'::jsonb, '\\x00'::bytea, 'x', 1, ${status}, 'upload')
    on conflict (id) do update set status = excluded.status`

/** Whether `componentId` wrote a notification of its kind `kind` to the member, or why not. */
const notify = async (componentId: string, kind: string, entityId: EntityId | null) => {
  const exit = await exitAs(
    database,
    system,
  )(
    sendComponentNotification(componentId as ComponentId, {
      userId: member.userId,
      title: "Ping",
      body: null,
      path: "/",
      groupKey: `${kind}:${entityId ?? "none"}`,
      // As the host stores it: the component's own name under its id.
      kind: `${componentId}:${kind}`,
      entityId,
      link: null,
    }),
  )
  return Exit.isSuccess(exit)
    ? exit.value
    : Cause.findErrorOption(exit.cause).pipe(
        Option.map((error) => error._tag),
        Option.getOrElse(() => "defect"),
      )
}

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Mia", "member")
  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "COMP", name: "Components", visibility: "workspace" }))
  await runAs(
    database,
    system,
  )(
    Effect.gen(function* () {
      yield* registerComponentItemTypes("test", [
        { name: "note", bare: false, container: false, linkable: true, searchable: true },
      ])
      yield* registerComponentNotificationKinds("test", [{ kind: "ping", bare: false }])
      const resolvers = yield* ItemResolvers
      yield* Effect.asVoid(
        resolvers.register({
          types: ["test:note"],
          routes: (ids) =>
            Effect.succeed(
              ids.map((id) => ({
                id,
                href: `/x/test/notes/${id}`,
                title: `Note ${texts.get(id) ?? ""}`.trim(),
                projectKey: null,
                number: null,
                channelId: null,
                startsAt: null,
              })),
            ),
          index: (ids) =>
            Effect.succeed(
              ids.map((id) => ({ id, title: "Quarterly note", text: texts.get(id) ?? "" })),
            ),
        }),
      )
    }),
  )
  open = await insertNote(project.id, false)
  hidden = await insertNote(project.id, true)
  texts.set(open, "zebracorn migration")
  texts.set(hidden, "zebracorn secret")
}, 60_000)

afterAll(() => database.drop())

describe("component items", () => {
  test("an item opens where its type's resolver says; one the viewer cannot see stays masked", async () => {
    const refs = await runAs(database, member.actor)(resolveEntities([open, hidden]))
    expect(refs[open]).toMatchObject({
      type: "test:note",
      title: "Note zebracorn migration",
      href: `/x/test/notes/${open}`,
      restricted: false,
    })
    expect(refs[hidden]).toEqual({ id: hidden, restricted: true, deleted: false })
  })

  test("search finds an item by the text its resolver indexes, for those who may see it", async () => {
    await runAs(
      database,
      system,
    )(
      indexItems("test:note", [open, hidden]).pipe(
        Effect.provideService(
          CommandScope,
          CommandScope.of({ name: "test.index", events: [], trailEntries: 0 }),
        ),
      ),
    )
    const page = await runAs(database, member.actor)(search({ q: "zebracorn" }))
    expect(page.hits.map((hit) => [hit.entityId, hit.url])).toEqual([
      [open, `/x/test/notes/${open}`],
    ])
    // A full reindex walks component types too.
    texts.set(open, "okapiform roadmap")
    await runAs(database, owner.actor)(reindexSearch)
    const again = await runAs(database, member.actor)(search({ q: "okapiform" }))
    expect(again.hits.map((hit) => hit.entityId)).toEqual([open])
  })

  test("external references keep a key and a URL; backlinks by key show visible sources only", async () => {
    const key = "github:issue:1:2"
    const url = "https://github.com/acme/app/issues/2"
    await runAs(
      database,
      owner.actor,
    )(
      Effect.gen(function* () {
        // The same key twice is one reference.
        yield* syncExternalReferences(open, [
          { key, url },
          { key, url: `${url}#again` },
        ])
        yield* syncExternalReferences(hidden, [{ key, url }])
      }),
    )
    const rows: Array<{ target_id: string | null; target_title: string | null; snippet: string }> =
      await database.superuser`select target_id, target_title, snippet from "references" where target_key = ${key}`
    expect(rows).toEqual([
      { target_id: null, target_title: null, snippet: url },
      { target_id: null, target_title: null, snippet: url },
    ])
    const sources = async (person: Person) =>
      (await runAs(database, person.actor)(externalBacklinks(key)))
        .flatMap((group) => group.items)
        .map((item) => [item.sourceId, item.href])
        .sort()
    expect(await sources(member)).toEqual([[open, `/x/test/notes/${open}`]])
    expect(await sources(owner)).toEqual(
      [
        [open, `/x/test/notes/${open}`],
        [hidden, `/x/test/notes/${hidden}`],
      ].sort(),
    )
    await runAs(database, owner.actor)(syncExternalReferences(open, []))
    expect(await sources(member)).toEqual([])
  })

  test("a component's notification kind needs registering and an entity its recipient can read", async () => {
    expect(await notify("test", "ping", open)).toBe(true)
    expect(await notify("test", "ping", hidden)).toBe(false)
    expect(await notify("test", "ping", null)).toBe(true)
    expect(await notify("test", "other", null)).toBe("ValidationError")
    // Another component cannot send this one's kind.
    expect(await notify("mail", "ping", null)).toBe("ValidationError")
    const inbox = await runAs(database, member.actor)(myNotifications(false))
    expect(inbox.filter((row) => row.kind === "test:ping").map((row) => row.entityId)).toEqual([
      null,
      open,
    ])
  })

  test("everything of a component hides while it is installed but not enabled", async () => {
    await setStatus("disabled")
    const refs = await runAs(database, member.actor)(resolveEntities([open]))
    expect(refs[open]).toEqual({ id: open, restricted: true, deleted: false })
    expect((await runAs(database, member.actor)(search({ q: "okapiform" }))).hits).toEqual([])
    const inbox = await runAs(database, member.actor)(myNotifications(false))
    expect(inbox.some((row) => row.kind === "test:ping")).toBe(false)
    expect(await notify("test", "ping", null)).toBe("ValidationError")
    await setStatus("enabled")
    expect((await runAs(database, member.actor)(search({ q: "okapiform" }))).hits).toHaveLength(1)
  })
})
