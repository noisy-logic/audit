import "../../test/dom.ts"
import { describe, expect, test } from "bun:test"
import { QueryClient, type QueryKey } from "@tanstack/query-core"
import type { DomainEvent } from "@audit/domain/events"
import type { DocId, EntityId, UserId } from "@audit/domain/ids"
import type { BoardCardState, BoardView, ListTasksQuery } from "@audit/domain/tasks/schema"
import { apiRequests, serveApi } from "../../test/api.ts"
import {
  boardId,
  boardView,
  card,
  columnsOf,
  doing,
  done,
  otherBoardId,
  projectId,
  taskId,
  todo,
} from "../../test/board-fixtures.ts"
import { docKeys } from "../docs/queries.ts"
import { keys } from "../queries.ts"
import { componentsKey } from "../extensions/enabled.ts"
import { applyMessage, registerRealtimeFeature } from "./cache.ts"
import { registerBuiltInRealtime } from "./builtin.ts"
// Loaded after dom.ts: the connection module reads `window` when it is evaluated.
const { resumeFrom } = await import("./connection.ts")

registerBuiltInRealtime()

type TaskChanged = Extract<DomainEvent, { _tag: "TaskChanged" }>

const taskEvent = (name: string, fields: Partial<TaskChanged>): TaskChanged => ({
  _tag: "TaskChanged",
  kind: "moved",
  entityId: taskId(name),
  projectId,
  actorId: null,
  version: 2,
  boardId,
  number: 1,
  ...fields,
})

const deliver = (queryClient: QueryClient, event: DomainEvent) =>
  applyMessage(queryClient, { _tag: "Event", seq: 1, event })

const allTasks: ListTasksQuery = {}
const urgent: ListTasksQuery = { priority: "urgent" }

/** A client holding the board view under two filters, plus whatever `seed` adds. */
const cacheWith = (seed: (queryClient: QueryClient) => void = () => {}) => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(keys.boardView(boardId, allTasks), boardView())
  queryClient.setQueryData(keys.boardView(boardId, urgent), boardView())
  seed(queryClient)
  return queryClient
}

const viewOf = (queryClient: QueryClient, query: ListTasksQuery = allTasks) =>
  queryClient.getQueryData<BoardView>(keys.boardView(boardId, query))

const stale = (queryClient: QueryClient, key: QueryKey) =>
  queryClient.getQueryState(key)?.isInvalidated ?? false

/** Answers the board's one-card requests with `answer` of the request's address. */
const serveCard = (answer: (url: URL) => BoardCardState) =>
  serveApi((request) =>
    request.url.pathname.endsWith("/card") ? Response.json(answer(request.url)) : undefined,
  )

/** Lets the requests the events started finish: a few turns of the event loop, no clock. */
const settled = async () => {
  for (let turn = 0; turn < 20; turn++) {
    const { promise, resolve } = Promise.withResolvers<void>()
    setImmediate(resolve)
    await promise
  }
}

describe("realtime task events on the board", () => {
  test("a move by someone else moves the card in every cached view of the board", () => {
    const queryClient = cacheWith()
    deliver(
      queryClient,
      taskEvent("a", { columnId: doing, columnCategory: "in_progress", position: "d" }),
    )
    for (const query of [allTasks, urgent]) {
      expect(columnsOf(viewOf(queryClient, query))).toEqual([
        { ids: [taskId("b")], count: 3, over: false },
        { ids: [taskId("c"), taskId("a")], count: 2, over: false },
        { ids: [], count: 0, over: false },
      ])
      expect(stale(queryClient, keys.boardView(boardId, query))).toBe(false)
    }
    const moved = viewOf(queryClient)?.columns[1]?.tasks[1]
    expect(moved).toMatchObject({ columnId: doing, columnCategory: "in_progress", version: 2 })
  })

  test("a move within a column reorders it and keeps every count", () => {
    const queryClient = cacheWith()
    deliver(queryClient, taskEvent("a", { columnId: todo, position: "c" }))
    expect(columnsOf(viewOf(queryClient))?.[0]).toEqual({
      ids: [taskId("b"), taskId("a")],
      count: 4,
      over: true,
    })
  })

  test("a deleted card leaves its column and the count drops", () => {
    const queryClient = cacheWith()
    deliver(queryClient, taskEvent("a", { kind: "deleted" }))
    expect(columnsOf(viewOf(queryClient))?.[0]).toEqual({
      ids: [taskId("b")],
      count: 3,
      over: false,
    })
  })

  test("a move of a card the view has not loaded asks for that card, not the whole board", async () => {
    const queryClient = cacheWith()
    serveCard(() => ({
      card: card("z", done, "z", { version: 2 }),
      counts: [
        { columnId: todo, taskCount: 3 },
        { columnId: doing, taskCount: 1 },
        { columnId: done, taskCount: 1 },
      ],
    }))
    deliver(queryClient, taskEvent("z", { columnId: done, position: "z" }))
    await settled()
    expect(columnsOf(viewOf(queryClient))).toEqual([
      { ids: [taskId("a"), taskId("b")], count: 3, over: false },
      { ids: [taskId("c")], count: 1, over: false },
      { ids: [taskId("z")], count: 1, over: false },
    ])
    expect(apiRequests.every((request) => request.url.pathname.endsWith("/card"))).toBe(true)
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
  })

  test("an edit comes as the card each view's filters show, or leaves a view it no longer fits", async () => {
    const queryClient = cacheWith()
    const counts = (todoCount: number) => [
      { columnId: todo, taskCount: todoCount },
      { columnId: doing, taskCount: 1 },
    ]
    serveCard((url) =>
      url.searchParams.get("priority") === "urgent"
        ? { card: null, counts: counts(3) }
        : { card: card("a", todo, "a", { title: "Renamed", version: 2 }), counts: counts(4) },
    )
    deliver(queryClient, taskEvent("a", { kind: "updated", title: "Renamed" }))
    await settled()
    expect(viewOf(queryClient)?.columns[0]?.tasks[0]?.title).toBe("Renamed")
    expect(columnsOf(viewOf(queryClient, urgent))?.[0]).toEqual({
      ids: [taskId("b")],
      count: 3,
      over: false,
    })
    // One request per set of filters, and no view is loaded again.
    expect(apiRequests).toHaveLength(2)
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
    expect(stale(queryClient, keys.boardView(boardId, urgent))).toBe(false)
  })

  test("an edit the person may not see takes the card off the board without showing it", async () => {
    const queryClient = cacheWith()
    serveCard(() => ({ card: null, counts: [{ columnId: todo, taskCount: 3 }] }))
    deliver(queryClient, taskEvent("a", { kind: "updated", title: "Secret" }))
    await settled()
    const shown = viewOf(queryClient)?.columns.flatMap((column) => column.tasks) ?? []
    expect(shown.map((task) => task.id)).not.toContain(taskId("a"))
    expect(columnsOf(viewOf(queryClient))?.[1]?.count).toBe(0)
  })

  test("a card past what a column has loaded waits for its page; the count still follows", async () => {
    const queryClient = cacheWith()
    serveCard(() => ({
      card: card("y", todo, "y"),
      counts: [
        { columnId: todo, taskCount: 5 },
        { columnId: doing, taskCount: 1 },
      ],
    }))
    deliver(queryClient, taskEvent("y", { kind: "created" }))
    await settled()
    expect(columnsOf(viewOf(queryClient))?.[0]).toEqual({
      ids: [taskId("a"), taskId("b")],
      count: 5,
      over: true,
    })
  })

  test("a view whose card cannot be fetched is loaded again, so it heals", async () => {
    const queryClient = cacheWith()
    serveApi(() => Response.json({ _tag: "Unavailable" }, { status: 503 }))
    deliver(queryClient, taskEvent("a", { kind: "updated" }))
    await settled()
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(true)
  })

  test("events of another board leave this board's views alone", () => {
    const queryClient = cacheWith()
    deliver(queryClient, taskEvent("a", { boardId: otherBoardId, columnId: doing, position: "d" }))
    expect(viewOf(queryClient)).toEqual(boardView())
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
  })

  test("a task event refreshes the task and task lists but not unrelated caches", () => {
    const task = keys.task(taskId("a"))
    const otherTask = keys.task(taskId("b"))
    const list = keys.tasks(projectId, {})
    const queryClient = cacheWith((client) => {
      for (const key of [task, otherTask, list, keys.members]) client.setQueryData(key, {})
    })
    deliver(queryClient, taskEvent("a", { kind: "updated" }))
    expect(stale(queryClient, task)).toBe(true)
    expect(stale(queryClient, list)).toBe(true)
    expect(stale(queryClient, otherTask)).toBe(false)
    expect(stale(queryClient, keys.members)).toBe(false)
  })

  test("adding, moving or deleting a task refreshes its project's open count; an edit does not", () => {
    const project = keys.project(projectId)
    const seeded = () => cacheWith((client) => client.setQueryData(project, {}))
    serveCard(() => ({ card: null, counts: [] }))
    for (const kind of ["created", "moved", "deleted", "restored"] as const) {
      const queryClient = seeded()
      deliver(queryClient, taskEvent("z", { kind }))
      expect(stale(queryClient, project)).toBe(true)
    }
    const queryClient = seeded()
    deliver(queryClient, taskEvent("a", { kind: "updated" }))
    expect(stale(queryClient, project)).toBe(false)
  })

  test("the echo of the client's own move, already applied, changes nothing", () => {
    const queryClient = cacheWith()
    deliver(
      queryClient,
      taskEvent("a", { columnId: doing, columnCategory: "in_progress", position: "d" }),
    )
    const once = viewOf(queryClient)
    deliver(
      queryClient,
      taskEvent("a", { columnId: doing, columnCategory: "in_progress", position: "d" }),
    )
    expect(columnsOf(viewOf(queryClient))).toEqual(columnsOf(once))
    expect(viewOf(queryClient)?.columns[1]?.tasks.map((task) => task.id)).toEqual([
      card("c", doing, "c").id,
      taskId("a"),
    ])
  })
})

const docA = "00000000-0000-4000-8000-0000000000d1" as EntityId
const docB = "00000000-0000-4000-8000-0000000000d2" as EntityId
/** The key the doc page reads. */
const docOf = (entityId: EntityId) => docKeys.doc(entityId as string as DocId)

const withBacklinks = () =>
  cacheWith((client) => {
    client.setQueryData(docKeys.backlinks(docA), [])
    client.setQueryData(docKeys.backlinks(docB), [])
    client.setQueryData(docOf(docA), {})
  })

const backlinksChanged = (entityId: EntityId | null): DomainEvent => ({
  _tag: "BacklinksChanged",
  entityId,
  projectId: null,
  actorId: null,
  version: null,
})

describe("realtime events for docs and backlinks", () => {
  test("BacklinksChanged refreshes the backlinks of that entity only", () => {
    const queryClient = withBacklinks()
    deliver(queryClient, backlinksChanged(docA))
    expect(stale(queryClient, docKeys.backlinks(docA))).toBe(true)
    expect(stale(queryClient, docKeys.backlinks(docB))).toBe(false)
    expect(stale(queryClient, docOf(docA))).toBe(false)
  })

  test("BacklinksChanged without an entity refreshes nothing", () => {
    const queryClient = withBacklinks()
    deliver(queryClient, backlinksChanged(null))
    expect(stale(queryClient, docKeys.backlinks(docA))).toBe(false)
    expect(stale(queryClient, docKeys.backlinks(docB))).toBe(false)
  })

  test("a doc change refreshes that doc and every backlink list, not the board", () => {
    const queryClient = withBacklinks()
    deliver(queryClient, {
      _tag: "DocChanged",
      kind: "edited",
      entityId: docA,
      docId: docOf(docA)[1],
      projectId: null,
      actorId: null,
      version: 3,
    })
    expect(stale(queryClient, docOf(docA))).toBe(true)
    expect(stale(queryClient, docKeys.backlinks(docA))).toBe(true)
    expect(stale(queryClient, docKeys.backlinks(docB))).toBe(true)
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
  })

  test("a resync refetches every cached query", () => {
    const queryClient = withBacklinks()
    applyMessage(queryClient, { _tag: "Resync", reason: "gap" })
    for (const query of queryClient.getQueryCache().getAll()) {
      expect(query.state.isInvalidated).toBe(true)
    }
  })
})

describe("realtime events for components", () => {
  const base = { entityId: null, projectId: null, actorId: null, version: null } as const

  test("ComponentsChanged reloads the enabled components only", () => {
    const queryClient = cacheWith((client) => {
      client.setQueryData(componentsKey, [])
      client.setQueryData(keys.session, {})
    })
    deliver(queryClient, { _tag: "ComponentsChanged", componentId: "mail", ...base })
    expect(stale(queryClient, componentsKey)).toBe(true)
    expect(stale(queryClient, keys.session)).toBe(false)
  })

  test("ComponentRealtime leaves every app query alone", () => {
    const queryClient = cacheWith((client) => {
      client.setQueryData(componentsKey, [])
      client.setQueryData(keys.notifications, [])
    })
    deliver(queryClient, {
      _tag: "ComponentRealtime",
      audience: "user",
      userId: "00000000-0000-4000-8000-0000000000e1" as UserId,
      componentId: "mail",
      topic: "inbox",
      data: { messageId: "m1" },
      ...base,
    })
    expect(stale(queryClient, componentsKey)).toBe(false)
    expect(stale(queryClient, keys.notifications)).toBe(false)
  })

  test("links.changed asks again only for the link cards that show one of its keys", () => {
    const shown = ["links", "preview", "https://github.com/acme/api/issues/1"]
    const other = ["links", "preview", "https://github.com/acme/api/issues/2"]
    const queryClient = cacheWith((client) => {
      client.setQueryData(shown, [
        { url: shown[2], key: "github:item:acme/api#1", view: { state: "hidden" } },
      ])
      client.setQueryData(other, [
        { url: other[2], key: "github:item:acme/api#2", view: { state: "hidden" } },
      ])
    })
    deliver(queryClient, {
      _tag: "ComponentRealtime",
      audience: "user",
      userId: "00000000-0000-4000-8000-0000000000e1" as UserId,
      componentId: "github",
      topic: "links.changed",
      data: { keys: ["github:item:acme/api#1"] },
      ...base,
    })
    expect(stale(queryClient, shown)).toBe(true)
    expect(stale(queryClient, other)).toBe(false)
  })
})

describe("realtime events for the person's own settings", () => {
  test("PreferencesChanged refetches Me in the person's other tabs, nothing else", () => {
    const queryClient = cacheWith((client) => {
      client.setQueryData(keys.session, {})
      client.setQueryData(keys.members, [])
    })
    deliver(queryClient, {
      _tag: "PreferencesChanged",
      userId: "00000000-0000-4000-8000-0000000000e1" as UserId,
      entityId: null,
      projectId: null,
      actorId: null,
      version: null,
    })
    expect(stale(queryClient, keys.session)).toBe(true)
    expect(stale(queryClient, keys.members)).toBe(false)
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
  })
})

describe("events replayed after a reconnect", () => {
  test("a replayed older move does not undo a newer one the view already has", () => {
    const queryClient = cacheWith()
    deliver(
      queryClient,
      taskEvent("a", { columnId: done, columnCategory: "done", position: "e", version: 3 }),
    )
    const newer = columnsOf(viewOf(queryClient))
    deliver(
      queryClient,
      taskEvent("a", { columnId: doing, columnCategory: "in_progress", position: "d", version: 2 }),
    )
    expect(columnsOf(viewOf(queryClient))).toEqual(newer)
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
  })

  test("a replayed deletion of a card already gone takes the server's count rather than guess", async () => {
    const queryClient = cacheWith()
    serveCard(() => ({
      card: null,
      counts: [
        { columnId: todo, taskCount: 3 },
        { columnId: doing, taskCount: 1 },
      ],
    }))
    deliver(queryClient, taskEvent("a", { kind: "deleted" }))
    deliver(queryClient, taskEvent("a", { kind: "deleted" }))
    await settled()
    expect(columnsOf(viewOf(queryClient))?.[0]?.count).toBe(3)
    expect(stale(queryClient, keys.boardView(boardId, allTasks))).toBe(false)
  })
})

describe("where a connection resumes", () => {
  const boot = "boot-1"

  test("the first connection resumes from the oldest data the page read, not a refetch", () => {
    expect(resumeFrom(undefined, { connectionId: boot, seq: 40 })).toEqual({
      connectionId: boot,
      lastSeq: 40,
    })
  })

  test("without any read and any earlier connection there is nothing to resume: refetch", () => {
    expect(resumeFrom(undefined, undefined)).toBeUndefined()
  })

  test("a scope change goes back to the oldest read not covered yet", () => {
    // Chat's queries were read at 37, while the previous connection (without chat) reached 52.
    expect(
      resumeFrom({ connectionId: boot, lastSeq: 52 }, { connectionId: boot, seq: 37 }),
    ).toEqual({ connectionId: boot, lastSeq: 37 })
    expect(resumeFrom({ connectionId: boot, lastSeq: 52 }, undefined)).toEqual({
      connectionId: boot,
      lastSeq: 52,
    })
  })

  test("a previous connection and a read from different server starts resume nothing: refetch", () => {
    expect(
      resumeFrom({ connectionId: boot, lastSeq: 52 }, { connectionId: "boot-2", seq: 3 }),
    ).toBeUndefined()
  })
})

describe("features added at run time", () => {
  test("a component's own part refreshes its queries, beside the app's, until removed", () => {
    const own = ["x", "mail", "folders"] as const
    const queryClient = cacheWith((client) => {
      client.setQueryData(own, [])
      client.setQueryData(componentsKey, [])
    })
    const remove = registerRealtimeFeature({
      events: { ComponentsChanged: { invalidate: () => [own] } },
    })
    const base = { entityId: null, projectId: null, actorId: null, version: null } as const
    deliver(queryClient, { _tag: "ComponentsChanged", componentId: "mail", ...base })
    expect(stale(queryClient, own)).toBe(true)
    expect(stale(queryClient, componentsKey)).toBe(true)

    remove()
    const later = cacheWith((client) => client.setQueryData(own, []))
    deliver(later, { _tag: "ComponentsChanged", componentId: "mail", ...base })
    expect(stale(later, own)).toBe(false)
  })
})
