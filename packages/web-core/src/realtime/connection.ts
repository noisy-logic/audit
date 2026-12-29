import type { PresenceViewer } from "@audit/domain/realtime"
import { RealtimeRpcs } from "@audit/contracts/realtime"
import type { EntityId } from "@audit/domain/ids"
import type { QueryClient } from "@tanstack/query-core"
import { Effect, Layer, Stream } from "effect"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { checkServer, reportServerReachable } from "../connection.ts"
import type { Readable } from "../store.ts"
import { discardHeld } from "../preload.ts"
import { applyMessage, invalidateLiveKeys } from "./cache.ts"
import { onPosition, type Position, positionOrIdle, takeOldestPosition } from "./position.ts"
import { presenceScopes, subscriptions } from "./scopes.ts"

const MAX_BACKOFF_MS = 30_000
/** How long a first connection waits for an answer on its way to bring a position to resume from. */
const FIRST_POSITION_WAIT_MS = 3_000
/** Every connection follows the workspace; the rest come from the views and features. */
const WORKSPACE_SCOPE = "workspace"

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

/**
 * Follows the live viewers of `scope` until the returned function is called. Pair with
 * `presenceOf` to read them.
 */
export const joinPresence = (scope: string): (() => void) => {
  presenceSlots.set(
    scope,
    presenceSlots.get(scope) ?? { viewers: EMPTY_VIEWERS, focusEntityId: null },
  )
  const release = presenceScopes.add(scope)
  return () => {
    release()
    presenceSlots.delete(scope)
  }
}

/**
 * Live viewers of `scope` (including the current user; callers filter), empty while nobody
 * follows it with `joinPresence`.
 */
export const presenceOf = (scope: string | null): Readable<ReadonlyArray<PresenceViewer>> => ({
  get: () =>
    scope === null ? EMPTY_VIEWERS : (presenceSlots.get(scope)?.viewers ?? EMPTY_VIEWERS),
  subscribe: (listener) => {
    if (scope === null) return () => {}
    const set = presenceListeners.get(scope) ?? new Set<() => void>()
    set.add(listener)
    presenceListeners.set(scope, set)
    return () => {
      set.delete(listener)
    }
  },
})

/**
 * Tells the server what this viewer has open inside a joined `scope`; the server throttles the
 * updates itself.
 */
export const setPresenceFocus = (scope: string, focusEntityId: EntityId | null): void => {
  const slot = presenceSlots.get(scope)
  if (slot === undefined || slot.focusEntityId === focusEntityId) return
  slot.focusEntityId = focusEntityId
  live?.updatePresence(scope, focusEntityId)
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

// --- Connection loop --------------------------------------------------------

/** How long before a page follows its scope its data may have been read: it loads, then draws. */
const READ_AHEAD_MS = 10_000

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

    const subscribed = client["realtime.subscribe"]({
      scopes: [...scopes],
      ...(resume === undefined ? {} : { resume }),
    }).pipe(
      Stream.runForEach((message) =>
        Effect.sync(() => {
          if (message._tag === "Hello") {
            onConnected(message.connectionId, message.seq)
            // A resumed connection has replayed what it missed, or the server sent a `Resync`.
            if (resume === undefined) {
              discardHeld()
              invalidateLiveKeys(queryClient)
            }
          }
          if (message._tag === "Event") {
            onSeq(message.seq)
            // Answers read ahead may predate it; later reads ask the server.
            discardHeld()
          }
          if (message._tag !== "Hello") applyMessage(queryClient, message)
        }),
      ),
    )
    // Who else is there is a side matter: refused (the item was deleted, or its access is gone), it
    // shows nobody, and the events go on. They are what tells the page about the item.
    const joins = presence.map((scope) => {
      // What this viewer has open is told once the server has them in the scope: an update sent
      // before the join answers is dropped.
      let told = false
      return client["presence.join"]({ scope }).pipe(
        Stream.runForEach((state) =>
          Effect.sync(() => {
            setViewers(state.scope, state.viewers)
            if (told) return
            told = true
            const focusEntityId = presenceSlots.get(scope)?.focusEntityId ?? null
            if (focusEntityId !== null) handle.updatePresence(scope, focusEntityId)
          }),
        ),
        Effect.exit,
        Effect.flatMap(() => Effect.sync(() => setViewers(scope, []))),
      )
    })
    for (const join of joins) yield* Effect.forkScoped(join)
    yield* subscribed.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (live === handle) live = null
        }),
      ),
    )
  }).pipe(Effect.scoped, Effect.provide(protocol))

/**
 * Keeps the realtime connection open while the app runs. Reconnects with capped exponential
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

  // The scopes of the last connection, and where the answers of the last moments stood: a page
  // reads its data first and follows its scope once drawn, so a scope that is new is replayed from
  // the oldest answer it may have been read with. The connection before it covered those answers
  // for its own scopes only.
  let followed: ReadonlySet<string> = new Set()
  let reads: ReadonlyArray<{ readonly at: number; readonly position: Position }> = []
  const noteRead = (position: Position) => {
    const at = Date.now()
    reads = [...reads.filter((read) => at - read.at < READ_AHEAD_MS), { at, position }]
  }
  const oldestRead = (scopes: ReadonlyArray<string>): Position | undefined => {
    const oldest = takeOldestPosition()
    if (oldest !== undefined) noteRead(oldest)
    const gained = scopes.some((scope) => !followed.has(scope))
    followed = new Set(scopes)
    if (!gained) return oldest
    const start = oldest?.connectionId ?? resume?.connectionId
    const from = Date.now() - READ_AHEAD_MS
    return reads
      .filter((read) => read.at > from && read.position.connectionId === start)
      .reduce<Position | undefined>(
        (low, { position }) => (low === undefined || position.seq < low.seq ? position : low),
        oldest,
      )
  }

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
    noteRead(position)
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
      // The first connection resumes from the page's first answers, when they are on their way.
      if (connectionId === undefined && resume === undefined) {
        await positionOrIdle(FIRST_POSITION_WAIT_MS)
        if (controller.signal.aborted) break
      }
      const scopes = [WORKSPACE_SCOPE, ...subscriptions.list()]
      const next = resumeFrom(resume, oldestRead(scopes))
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
