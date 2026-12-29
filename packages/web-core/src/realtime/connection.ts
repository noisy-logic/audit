import type { PresenceViewer } from "@audit/domain/realtime"
import { RealtimeRpcs } from "@audit/contracts/realtime"
import type { EntityId } from "@audit/domain/ids"
import type { QueryClient } from "@tanstack/query-core"
import { Effect, Fiber, Layer, Queue, Stream } from "effect"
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
/** How long a change of scopes waits for the rest of its navigation before it is made. */
const CHANGE_SETTLE_MS = 100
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

/** What a connection asks of the loop that keeps it, and tells it. */
interface ConnectionHooks {
  /** The event scopes to follow now, the workspace's included. */
  readonly scopes: () => ReadonlyArray<string>
  /** The scopes whose live viewers to follow now. */
  readonly presence: () => ReadonlyArray<string>
  /** Where a subscription to `scopes` resumes from (`resumeFrom`), noted as covered. */
  readonly nextResume: (scopes: ReadonlyArray<string>) => Resume | undefined
  readonly onConnected: (connectionId: string, seq: number) => void
  /**
   * Whether to apply event `seq`: not when it was applied already. `settled`: it comes from the
   * only subscription, after its `Hello`, so the position moves to it.
   */
  readonly onEvent: (seq: number, settled: boolean) => boolean
  /** Hands the loop the way to reach this connection; the returned function takes it back. */
  readonly attach: (signal: (signal: Signal) => void) => () => void
}

/**
 * `Change`: the scopes or the presence changed. `Resume`: a read came back older than what the
 * subscription covers, so it subscribes again from there. `End`: a stream of the connection ended.
 */
type Signal = { readonly _tag: "Change" | "Resume" } | { readonly _tag: "End" }

/** A scope set as one comparable key. */
const keyOf = (scopes: ReadonlyArray<string>) => scopes.toSorted().join(" ")

/**
 * Opens one socket and keeps it while it works: a change of scopes subscribes again on the same
 * socket, and the earlier subscription stops only once the new one has said `Hello`, so whatever
 * happened in between reaches one of them (an event both deliver is applied once, `onEvent`). The
 * position moves only with the subscription in use after its `Hello`: until then the new set
 * covers no more than where it started, and a socket that drops resumes from there. Presence joins
 * start and stop one by one. Resolves when the subscription ends (the socket dropped, the server
 * refused a scope); the caller decides whether to reconnect.
 */
const connectOnce = (
  protocol: typeof ProtocolLive,
  queryClient: QueryClient,
  hooks: ConnectionHooks,
) =>
  Effect.gen(function* () {
    const client = yield* RpcClient.make(RealtimeRpcs)
    const signals = yield* Queue.unbounded<Signal>()
    yield* Effect.acquireRelease(
      Effect.sync(() => hooks.attach((signal) => Queue.offerUnsafe(signals, signal))),
      (detach) => Effect.sync(detach),
    )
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
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (live === handle) live = null
      }),
    )

    /** Runs a subscription beside the loop; its end ends the connection while `current()` holds. */
    const fork = (stream: Effect.Effect<void, unknown>, current: () => boolean) =>
      Effect.forkScoped(
        stream.pipe(
          Effect.exit,
          Effect.flatMap(() =>
            current() ? Queue.offer(signals, { _tag: "End" as const }) : Effect.void,
          ),
        ),
      )

    // --- Events: the subscription in use, and the one it replaces until the new one's `Hello`.
    let active: { readonly key: string; readonly fiber: Fiber.Fiber<void> } | undefined
    let handingOver: Fiber.Fiber<void> | undefined

    const subscribe = (scopes: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const resume = hooks.nextResume(scopes)
        const previous = active
        if (previous !== undefined) {
          if (handingOver === undefined) handingOver = previous.fiber
          // A subscription that had not said `Hello` yet covers nothing: the newest takes over.
          else yield* Fiber.interrupt(previous.fiber)
        }
        const key = keyOf(scopes)
        let fiber: Fiber.Fiber<void> | undefined
        let greeted = false
        const stream = client["realtime.subscribe"]({
          scopes: [...scopes],
          ...(resume === undefined ? {} : { resume }),
        }).pipe(
          Stream.runForEach((message) =>
            Effect.gen(function* () {
              if (message._tag === "Hello") {
                greeted = true
                hooks.onConnected(message.connectionId, message.seq)
                // A resumed subscription has replayed what it missed, or the server sent a `Resync`.
                if (resume === undefined) {
                  discardHeld()
                  invalidateLiveKeys(queryClient)
                }
                // This one covers everything from here: the one before it may stop.
                const replaced = handingOver
                if (replaced !== undefined && active?.fiber === fiber) {
                  handingOver = undefined
                  yield* Fiber.interrupt(replaced)
                }
                return
              }
              if (message._tag === "Event") {
                const settled = greeted && handingOver === undefined && active?.fiber === fiber
                if (!hooks.onEvent(message.seq, settled)) return
                // Answers read ahead may predate it; later reads ask the server.
                discardHeld()
              }
              applyMessage(queryClient, message)
            }),
          ),
        )
        fiber = yield* fork(stream, () => active?.fiber === fiber || handingOver === fiber)
        active = { key, fiber }
      })

    // --- Presence: one join per scope.
    const joins = new Map<string, Fiber.Fiber<void>>()
    const join = (scope: string) =>
      Effect.gen(function* () {
        // What this viewer has open is told once the server has them in the scope: an update sent
        // before the join answers is dropped.
        let told = false
        const stream = client["presence.join"]({ scope }).pipe(
          Stream.runForEach((state) =>
            Effect.sync(() => {
              setViewers(state.scope, state.viewers)
              if (told) return
              told = true
              const focusEntityId = presenceSlots.get(scope)?.focusEntityId ?? null
              if (focusEntityId !== null) handle.updatePresence(scope, focusEntityId)
            }),
          ),
        )
        // Who else is there is a side matter: refused (the item was deleted, or its access is
        // gone), it shows nobody, and the events go on. They are what tells the page about the
        // item. The next change of scopes asks again.
        let fiber: Fiber.Fiber<void> | undefined
        const ended = Effect.sync(() => {
          if (joins.get(scope) !== fiber) return
          joins.delete(scope)
          setViewers(scope, [])
        })
        fiber = yield* Effect.forkScoped(stream.pipe(Effect.exit, Effect.andThen(ended)))
        joins.set(scope, fiber)
      })

    const reconcile = (resubscribe: boolean) =>
      Effect.gen(function* () {
        const scopes = hooks.scopes()
        if (resubscribe || active === undefined || active.key !== keyOf(scopes)) {
          yield* subscribe(scopes)
        }
        const presence = new Set(hooks.presence())
        for (const [scope, fiber] of joins) {
          if (presence.has(scope)) continue
          joins.delete(scope)
          yield* Fiber.interrupt(fiber)
        }
        for (const scope of presence) if (!joins.has(scope)) yield* join(scope)
      })

    yield* reconcile(true)
    while (true) {
      const signal = yield* Queue.take(signals)
      if (signal._tag === "End") return
      // A navigation releases the scopes of one page and adds those of the next as each mounts:
      // what comes in a short while is one change.
      yield* Effect.sleep(CHANGE_SETTLE_MS)
      const pending = [signal, ...(yield* Queue.clear(signals))]
      if (pending.some((next) => next._tag === "End")) return
      yield* reconcile(pending.some((next) => next._tag === "Resume"))
    }
  }).pipe(Effect.scoped, Effect.provide(protocol))

/**
 * Keeps the realtime connection open while the app runs. Reconnects with capped exponential
 * backoff after failures, and resumes from the last sequence. A change of the scope or presence
 * set is made on the open connection. Returns a stop function. `protocol` is the socket the
 * connections use.
 */
export const startRealtime = (
  queryClient: QueryClient,
  protocol: typeof ProtocolLive = ProtocolLive,
): (() => void) => {
  const controller = new AbortController()
  let resume: Resume | undefined
  let connectionId: string | undefined
  let open: AbortController | undefined
  let signal: ((signal: Signal) => void) | undefined
  // A server restart was seen (`resumeFrom`): every attempt resumes from nothing until one got its
  // `Hello`, which refetches the live queries. A response arriving after an attempt that ended
  // early would otherwise give the next one a position to resume from and skip the resync.
  let mustResync = false
  let attempt = 0
  // Sequences applied above `resume`: those a replaced subscription delivered before the new one's
  // `Hello`, and those a new one replayed before it. The new one, or the next socket resuming
  // from `resume`, may deliver them again.
  const applied = new Set<number>()
  const settle = (id: string, lastSeq: number) => {
    resume = { connectionId: id, lastSeq }
    for (const seq of applied) if (seq <= lastSeq) applied.delete(seq)
  }

  // The scopes of the last subscription, and where the answers of the last moments stood: a page
  // reads its data first and follows its scope once drawn, so a scope that is new is replayed from
  // the oldest answer it may have been read with. The subscription before it covered those answers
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

  // Between connections there is nothing to tell: the next one reads the sets as they are then.
  const changed = () => signal?.({ _tag: "Change" })
  const unsubscribeScopes = subscriptions.onChange(changed)
  const unsubscribePresence = presenceScopes.onChange(changed)
  // The sequence the open subscription covers from. A response read before it (sent before the
  // subscription started, answered after) may lack events in between: subscribe again from it.
  let covered: Resume | undefined
  const unsubscribePositions = onPosition((position) => {
    noteRead(position)
    if (
      covered !== undefined &&
      position.connectionId === covered.connectionId &&
      position.seq < covered.lastSeq
    ) {
      covered = undefined
      signal?.({ _tag: "Resume" })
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

  const hooks: ConnectionHooks = {
    scopes: () => [WORKSPACE_SCOPE, ...subscriptions.list()],
    presence: () => presenceScopes.list(),
    nextResume: (scopes) => {
      const next = resumeFrom(resume, oldestRead(scopes))
      if (next === undefined && resume !== undefined) mustResync = true
      resume = mustResync ? undefined : next
      covered = resume
      return resume
    },
    onConnected: (id, seq) => {
      // Sequences of another server start say nothing about this one's.
      if (id !== connectionId) applied.clear()
      connectionId = id
      attempt = 0
      mustResync = false
      reportServerReachable(true)
      // Covered up to `seq` now, even if no event arrives before the next change.
      settle(id, seq)
      covered = resume
    },
    onEvent: (seq, settled) => {
      const fresh = !applied.has(seq)
      if (settled && connectionId !== undefined) settle(connectionId, seq)
      else applied.add(seq)
      return fresh
    },
    attach: (next) => {
      signal = next
      return () => {
        if (signal === next) signal = undefined
      }
    },
  }

  const run = async () => {
    while (!controller.signal.aborted) {
      open = new AbortController()
      // The first connection resumes from the page's first answers, when they are on their way.
      if (connectionId === undefined && resume === undefined) {
        await positionOrIdle(FIRST_POSITION_WAIT_MS)
        if (controller.signal.aborted) break
      }
      try {
        await Effect.runPromise(connectOnce(protocol, queryClient, hooks), { signal: open.signal })
      } catch {
        // Fall through to the backoff below; the next attempt resumes or resyncs.
      }
      if (controller.signal.aborted) break
      void checkServer()
      attempt += 1
      await sleep(Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(attempt, 5)))
    }
  }

  void run()
  return () => {
    controller.abort()
    open?.abort()
    unsubscribeScopes()
    unsubscribePresence()
    unsubscribePositions()
  }
}
