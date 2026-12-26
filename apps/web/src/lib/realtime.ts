import type { DomainEvent } from "@audit/domain/events"
import type { PresenceViewer, RealtimeMessage } from "@audit/domain/realtime"
import { RealtimeRpcs } from "@audit/contracts/realtime"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import type { EntityId } from "@audit/domain/ids"
import type { EntityRef } from "@audit/domain/docs/schema"
import type { QueryClient, QueryKey } from "@tanstack/react-query"
import { useEffect, useSyncExternalStore } from "react"
import { Effect, Layer, Stream } from "effect"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { checkServer, reportServerReachable } from "./connection.ts"
import { chatKeys, messageChangeKeys } from "./chat.ts"
import { adminComponentsKey, componentsKey } from "./extensions/enabled.ts"
import { dispatchComponentRealtime } from "./extensions/realtime.ts"
import { keys } from "./queries.ts"
import { onPosition, type Position, takeOldestPosition } from "./realtime-position.ts"

const MAX_BACKOFF_MS = 30_000
const ALWAYS_SCOPES = ["workspace", "inbox"]

const socketUrl = () => {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws"
  return `${scheme}://${window.location.host}/rpc`
}

const SocketLive = Layer.effect(Socket.Socket, Socket.makeWebSocket(socketUrl())).pipe(
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
)

export const ProtocolLive = RpcClient.layerProtocolSocket().pipe(
  Layer.provide([RpcSerialization.layerJson, SocketLive]),
)

// --- Scope registry ---------------------------------------------------------

/**
 * Ref-counted set of scopes. Components register the scopes they display; any change restarts the
 * realtime connection with the new set (resuming from the last sequence).
 */
class ScopeRegistry {
  private readonly counts = new Map<string, number>()
  private readonly listeners = new Set<() => void>()

  add(scope: string): () => void {
    this.counts.set(scope, (this.counts.get(scope) ?? 0) + 1)
    this.emit()
    return () => {
      const next = (this.counts.get(scope) ?? 1) - 1
      if (next <= 0) this.counts.delete(scope)
      else this.counts.set(scope, next)
      this.emit()
    }
  }

  list(): string[] {
    return [...this.counts.keys()]
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit() {
    for (const listener of this.listeners) listener()
  }
}

const subscriptions = new ScopeRegistry()
const presenceScopes = new ScopeRegistry()

/** Subscribes the realtime connection to `scopes` while the calling component is mounted. */
export const useRealtimeScopes = (scopes: ReadonlyArray<string | null>) => {
  const key = scopes.filter((scope): scope is string => scope !== null).join("|")
  useEffect(() => {
    const release = key === "" ? [] : key.split("|").map((scope) => subscriptions.add(scope))
    return () => {
      for (const done of release) done()
    }
  }, [key])
}

/**
 * Keeps a chip or embed card in a note current while it shows a live entity: task and channel
 * renames and event changes and deletions reach it without a reload (doc and person changes reach
 * the whole workspace anyway). `ref` is the resolved reference, `undefined` while it loads; a
 * restricted or deleted one is not followed, since the server refuses a scope it cannot read.
 */
export const useLinkedEntityScope = (ref: EntityRef | null | undefined, inNote: boolean) => {
  const scope =
    !inNote || ref === null || ref === undefined || ref.restricted || ref.deleted
      ? null
      : ref.type === "channel"
        ? `channel:${ref.id}`
        : ref.type === "task" || ref.type === "event"
          ? `entity:${ref.id}`
          : null
  useRealtimeScopes([scope])
}

// --- Presence ---------------------------------------------------------------

interface PresenceSlot {
  viewers: ReadonlyArray<PresenceViewer>
  focusEntityId: EntityId | null
}

const EMPTY_VIEWERS: ReadonlyArray<PresenceViewer> = []
const presenceSlots = new Map<string, PresenceSlot>()
const presenceListeners = new Map<string, Set<() => void>>()

const setViewers = (scope: string, viewers: ReadonlyArray<PresenceViewer>) => {
  const slot = presenceSlots.get(scope)
  if (slot === undefined) return
  slot.viewers = viewers
  for (const listener of presenceListeners.get(scope) ?? []) listener()
}

const subscribePresence = (scope: string | null, listener: () => void) => {
  if (scope === null) return () => {}
  const set = presenceListeners.get(scope) ?? new Set<() => void>()
  set.add(listener)
  presenceListeners.set(scope, set)
  return () => {
    set.delete(listener)
  }
}

/**
 * Live viewers of `scope` (including the current user; callers filter). `focusEntityId` is what the
 * caller has open inside that scope; changes are sent to the server throttled by the server itself.
 */
export const usePresence = (
  scope: string | null,
  focusEntityId: EntityId | null = null,
): ReadonlyArray<PresenceViewer> => {
  useEffect(() => {
    if (scope === null) return
    presenceSlots.set(
      scope,
      presenceSlots.get(scope) ?? { viewers: EMPTY_VIEWERS, focusEntityId: null },
    )
    const release = presenceScopes.add(scope)
    return () => {
      release()
      presenceSlots.delete(scope)
    }
  }, [scope])

  useEffect(() => {
    if (scope === null) return
    const slot = presenceSlots.get(scope)
    if (slot === undefined || slot.focusEntityId === focusEntityId) return
    slot.focusEntityId = focusEntityId
    live?.updatePresence(scope, focusEntityId)
  }, [scope, focusEntityId])

  return useSyncExternalStore(
    (listener) => subscribePresence(scope, listener),
    () => (scope === null ? EMPTY_VIEWERS : (presenceSlots.get(scope)?.viewers ?? EMPTY_VIEWERS)),
    () => EMPTY_VIEWERS,
  )
}

/** Tells the server this viewer is (or stopped) typing in `scope`; the server expires it on its own. */
export const sendTyping = (scope: string, typing: boolean) => {
  const focusEntityId = presenceSlots.get(scope)?.focusEntityId ?? null
  live?.updatePresence(scope, focusEntityId, typing)
}
// --- Live connection --------------------------------------------------------

interface LiveHandle {
  updatePresence: (scope: string, focusEntityId: EntityId | null, typing?: boolean) => void
}

let live: LiveHandle | null = null

// --- Cache updates ----------------------------------------------------------

/**
 * What shows an entity inside notes: its link and mention chips (title, deleted) and its embed card.
 * Their clients subscribe to `entity:<id>` (`channel:<id>`) while a note shows them.
 */
const linkedEntityKeys = (id: string): ReadonlyArray<QueryKey> => [
  ["entity-refs", id],
  ["doc", id, "embed"],
]

/** Query keys made stale by a domain event; prefixes cover every related query. */
export const invalidationsFor = (event: DomainEvent): ReadonlyArray<QueryKey> => {
  switch (event._tag) {
    case "MembersChanged":
      return [keys.members, keys.session]
    case "InvitesChanged":
      return [keys.invites]
    case "TeamsChanged":
      return [keys.teams]
    case "RolesChanged":
      return [keys.session]
    case "WorkspaceUpdated":
      return [keys.workspace, keys.session]
    case "ProfileUpdated":
      return [keys.session, keys.members]
    case "PreferencesChanged":
      return [keys.session]
    case "BacklinksChanged":
      return event.entityId === null ? [] : [["backlinks", event.entityId]]
    case "TagsChanged":
      return [["tags"]]
    case "ProjectChanged":
      return [["projects"], ["admin", "projects"], ["project"], ["access"]]
    case "BoardChanged":
      return [
        ["boards"],
        ["board"],
        ["tasks"],
        ["calendar"],
        ["mine"],
        ...(event.kind === "label_changed" ? [["labels"]] : []),
      ]
    case "TaskChanged":
      return [
        ["tasks"],
        ["calendar"],
        ["mine"],
        ["task", event.entityId],
        // The project's open task count changes when a task is added, removed, opened or closed.
        ...(event.kind === "updated" || event.projectId === null
          ? []
          : [keys.project(event.projectId)]),
        ...(event.entityId === null ? [] : linkedEntityKeys(event.entityId)),
      ]
    case "CommentChanged":
      return [["task", event.taskId]]
    case "NotificationChanged":
      return [["notifications"]]
    case "DocChanged":
      return [
        ["docs"],
        ["doc", event.docId],
        ["doc-versions", event.docId],
        ["doc-comments", event.docId],
        ["backlinks"],
        ["entity-refs"],
      ]
    case "ChannelChanged":
      return [
        chatKeys.channels,
        chatKeys.browse,
        chatKeys.channel(event.channelId),
        ["chat", "admin"],
        ...linkedEntityKeys(event.channelId),
      ]
    case "MessageChanged":
      return messageChangeKeys(event.channelId)
    case "ReadStateChanged":
      return [chatKeys.channels, chatKeys.threads, ["chat", "thread"]]
    case "EventChanged":
      return [["calendar-events"], ...linkedEntityKeys(event.eventId)]
    case "CalendarChanged":
      return [["calendars"], ["calendar-events"]]
    case "ComponentsChanged":
      return [componentsKey, adminComponentsKey]
    // Handed to the component's own web code (`useHost().onRealtime`); no app query depends on it.
    case "ComponentRealtime":
      return []
  }
}

type TaskChangedEvent = Extract<DomainEvent, { _tag: "TaskChanged" }>

const isOverWip = (wipLimit: number | null, count: number) => wipLimit !== null && count > wipLimit

const byPosition = (a: TaskCard, b: TaskCard) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0

/**
 * Applies a `moved` or `deleted` task event to one cached board view without refetching. Returns
 * `undefined` when the view cannot be patched exactly (the card is missing, or the target column is
 * not in the view), so the caller refetches instead.
 */
export const patchBoardView = (view: BoardView, event: TaskChangedEvent): BoardView | undefined => {
  if (event.entityId === null) return undefined
  const taskId = event.entityId
  const source = view.columns.find((column) => column.tasks.some((task) => task.id === taskId))
  const card = source?.tasks.find((task) => task.id === taskId)
  if (source === undefined || card === undefined) return undefined
  // A replayed event the view already reflects, or one older than it: nothing to apply. Replays
  // can deliver an event twice (see `resumeFrom`), so the patch must not apply it again.
  if (event.version !== undefined && event.version !== null && card.version >= event.version) {
    return event.kind === "moved" ? view : undefined
  }

  if (event.kind === "deleted") {
    return {
      ...view,
      columns: view.columns.map((column) => {
        if (column.id !== source.id) return column
        const tasks = column.tasks.filter((task) => task.id !== taskId)
        const taskCount = column.taskCount - 1
        return { ...column, tasks, taskCount, overWipLimit: isOverWip(column.wipLimit, taskCount) }
      }),
    }
  }
  if (event.kind !== "moved") return undefined

  const targetId = event.columnId ?? source.id
  const target = view.columns.find((column) => column.id === targetId)
  if (target === undefined || event.position === undefined) return undefined

  const moved: TaskCard = {
    ...card,
    columnId: target.id,
    columnCategory: event.columnCategory ?? target.category,
    position: event.position,
    version: event.version ?? card.version,
  }

  return {
    ...view,
    columns: view.columns.map((column) => {
      const isSource = column.id === source.id
      const isTarget = column.id === target.id
      if (!isSource && !isTarget) return column
      const without = column.tasks.filter((task) => task.id !== taskId)
      const tasks = isTarget ? [...without, moved].toSorted(byPosition) : without
      const taskCount = column.taskCount + (isTarget ? 1 : 0) - (isSource ? 1 : 0)
      return { ...column, tasks, taskCount, overWipLimit: isOverWip(column.wipLimit, taskCount) }
    }),
  }
}

const applyTaskEvent = (queryClient: QueryClient, event: TaskChangedEvent) => {
  const patchable = event.kind === "moved" || event.kind === "deleted"
  if (event.boardId !== null) {
    const cached = queryClient.getQueriesData<BoardView>({
      queryKey: ["board", event.boardId, "view"],
    })
    for (const [key, view] of cached) {
      if (view === undefined) continue
      const patched = patchable ? patchBoardView(view, event) : undefined
      if (patched === undefined) void queryClient.invalidateQueries({ queryKey: key })
      else queryClient.setQueryData(key, patched)
    }
  }
  for (const key of invalidationsFor(event)) {
    // Board views are patched above when possible; everything else refetches.
    if (key[0] === "board") continue
    void queryClient.invalidateQueries({ queryKey: key })
  }
}

/** Applies one realtime message to the query cache: patches board views, invalidates the rest. */
export const applyMessage = (queryClient: QueryClient, message: RealtimeMessage) => {
  if (message._tag === "Resync") {
    void queryClient.invalidateQueries()
    return
  }
  const event = message.event
  if (event._tag === "ComponentRealtime") {
    dispatchComponentRealtime(event)
    return
  }
  if (event._tag === "TaskChanged") {
    applyTaskEvent(queryClient, event)
    return
  }
  for (const key of invalidationsFor(event)) {
    void queryClient.invalidateQueries({ queryKey: key })
  }
}

/**
 * Query families the per-event handlers above patch. A fresh subscription (no resume) does not
 * replay events committed before it, so the cache is refetched across all of them.
 */
const LIVE_KEY_FAMILIES: ReadonlyArray<QueryKey> = [
  keys.session,
  keys.members,
  keys.invites,
  keys.teams,
  keys.workspace,
  keys.projects,
  keys.adminProjects,
  ["project"],
  ["access"],
  ["boards"],
  ["board"],
  ["tasks"],
  ["task"],
  ["calendar"],
  ["calendars"],
  ["calendar-events"],
  ["mine"],
  ["labels"],
  ["notifications"],
  ["docs"],
  ["doc"],
  ["doc-versions"],
  ["doc-comments"],
  ["backlinks"],
  ["entity-refs"],
  chatKeys.channels,
  chatKeys.browse,
  ["chat", "channel"],
  ["chat", "admin"],
  chatKeys.threads,
  ["chat", "thread"],
]

const invalidateLiveKeys = (queryClient: QueryClient) => {
  for (const key of LIVE_KEY_FAMILIES) void queryClient.invalidateQueries({ queryKey: key })
}

// --- Connection loop --------------------------------------------------------

export interface Resume {
  readonly connectionId: string
  readonly lastSeq: number
}

/**
 * Where a connection about to open resumes: from the previous connection's last sequence, moved
 * back to the oldest API response not covered yet. That response's data reflects the events up to
 * its sequence, so replaying from there misses nothing, even for scopes the previous connection
 * did not have. Events can then arrive twice; invalidations are harmless twice and the board patch
 * checks versions. Without either there is nothing to resume from: the live queries refetch. A
 * position from another server start makes the server answer `Resync`, which refetches everything,
 * as does a gap longer than its replay buffer.
 *
 * When the previous connection and the response come from different server starts (a restart),
 * nothing can be resumed: the events between the old socket dropping and the response were never
 * replayed by anyone, and the new start cannot replay what the old one sent. The live queries
 * refetch.
 */
export const resumeFrom = (
  previous: Resume | undefined,
  oldest: Position | undefined,
): Resume | undefined => {
  if (oldest === undefined) return previous
  if (previous === undefined) return { connectionId: oldest.connectionId, lastSeq: oldest.seq }
  if (previous.connectionId !== oldest.connectionId) return undefined
  return { connectionId: previous.connectionId, lastSeq: Math.min(previous.lastSeq, oldest.seq) }
}

/**
 * Opens one connection with the current scopes. Resolves when it ends; the caller decides whether
 * to reconnect.
 */
const connectOnce = (
  protocol: typeof ProtocolLive,
  queryClient: QueryClient,
  scopes: ReadonlyArray<string>,
  presence: ReadonlyArray<string>,
  resume: Resume | undefined,
  onConnected: (connectionId: string, seq: number) => void,
  onSeq: (seq: number) => void,
) =>
  Effect.gen(function* () {
    const client = yield* RpcClient.make(RealtimeRpcs)
    const handle: LiveHandle = {
      updatePresence: (scope, focusEntityId, typing) => {
        // Fire-and-forget: runFork, not runPromise, so an interrupted socket can't surface as an unhandled rejection.
        Effect.runFork(
          client["presence.update"]({
            scope,
            focusEntityId,
            ...(typing === undefined ? {} : { typing }),
          }).pipe(Effect.ignore),
        )
      },
    }
    live = handle
    for (const scope of presence) {
      const focusEntityId = presenceSlots.get(scope)?.focusEntityId ?? null
      if (focusEntityId !== null) handle.updatePresence(scope, focusEntityId)
    }

    const subscribed = client["realtime.subscribe"]({
      scopes: [...scopes],
      ...(resume === undefined ? {} : { resume }),
    }).pipe(
      Stream.runForEach((message) =>
        Effect.sync(() => {
          if (message._tag === "Hello") {
            onConnected(message.connectionId, message.seq)
            // A resumed connection has replayed what it missed, or the server sent a `Resync`.
            if (resume === undefined) invalidateLiveKeys(queryClient)
          }
          if (message._tag === "Event") onSeq(message.seq)
          if (message._tag !== "Hello") applyMessage(queryClient, message)
        }),
      ),
    )
    const joins = presence.map((scope) =>
      client["presence.join"]({ scope }).pipe(
        Stream.runForEach((state) => Effect.sync(() => setViewers(state.scope, state.viewers))),
      ),
    )
    yield* Effect.all([subscribed, ...joins], { concurrency: "unbounded" }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (live === handle) live = null
        }),
      ),
    )
  }).pipe(Effect.scoped, Effect.provide(protocol))

/**
 * Keeps the realtime connection open while the app is mounted. Reconnects with capped exponential
 * backoff after failures, resumes from the last sequence, and restarts immediately when the scope
 * set changes. Returns a stop function. `protocol` is the socket the connections use.
 */
export const startRealtime = (
  queryClient: QueryClient,
  protocol: typeof ProtocolLive = ProtocolLive,
): (() => void) => {
  const controller = new AbortController()
  let resume: Resume | undefined
  let connectionId: string | undefined
  let restart: AbortController | undefined
  let restartRequested = false
  // A server restart was seen (`resumeFrom`): every attempt resumes from nothing until one got its
  // `Hello`, which refetches the live queries. A response arriving after an attempt that ended
  // early would otherwise give the next one a position to resume from and skip the resync.
  let mustResync = false

  const requestRestart = () => {
    restartRequested = true
    restart?.abort()
  }
  const unsubscribeScopes = subscriptions.onChange(requestRestart)
  const unsubscribePresence = presenceScopes.onChange(requestRestart)
  // The sequence the open connection covers from. A response read before it (sent before the
  // socket opened, answered after) may lack events in between: reconnect from it.
  let covered: Resume | undefined
  const unsubscribePositions = onPosition((position) => {
    if (
      covered !== undefined &&
      position.connectionId === covered.connectionId &&
      position.seq < covered.lastSeq
    ) {
      covered = undefined
      requestRestart()
    }
  })

  const sleep = (ms: number) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, ms)
    controller.signal.addEventListener("abort", () => {
      clearTimeout(timer)
      resolve()
    })
    return promise
  }

  const run = async () => {
    let attempt = 0
    while (!controller.signal.aborted) {
      restart = new AbortController()
      restartRequested = false
      const scopes = [...ALWAYS_SCOPES, ...subscriptions.list()]
      const next = resumeFrom(resume, takeOldestPosition())
      if (next === undefined && resume !== undefined) mustResync = true
      resume = mustResync ? undefined : next
      covered = resume
      try {
        await Effect.runPromise(
          connectOnce(
            protocol,
            queryClient,
            scopes,
            presenceScopes.list(),
            resume,
            (id, seq) => {
              connectionId = id
              attempt = 0
              mustResync = false
              reportServerReachable(true)
              // Covered up to `seq` now, even if no event arrives before the next restart.
              resume = { connectionId: id, lastSeq: seq }
              covered = resume
            },
            (seq) => {
              if (connectionId !== undefined) resume = { connectionId, lastSeq: seq }
            },
          ),
          { signal: restart.signal },
        )
      } catch {
        // Fall through to the backoff below; the next attempt resumes or resyncs.
      }
      if (controller.signal.aborted) break
      if (restartRequested) continue
      void checkServer()
      attempt += 1
      await sleep(Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 5)))
    }
  }

  void run()
  return () => {
    controller.abort()
    restart?.abort()
    unsubscribeScopes()
    unsubscribePresence()
    unsubscribePositions()
  }
}
