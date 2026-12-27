/**
 * Closes realtime sockets whose session or document access no longer holds.
 *
 * Sockets authenticate once at upgrade. Changes after that (deactivation, role or 2FA changes,
 * project archive, team or channel membership changes, role changes, revoked sessions) must not leave the socket
 * open. Membership and role changes and ended sessions (`SessionsEnded`: a provider switch, a
 * revocation) close the affected users' sockets, everyone's when it names nobody. Other access changes re-check the
 * sockets whose `recheckOn` says the change can affect them. A periodic sweep re-checks every socket
 * and covers session revocation, which emits no domain event. Clients reconnect and re-authorise.
 */
import { EventBus } from "@audit/application/shared/event-bus"
import { ACCESS_SIGNAL, type AccessNotice } from "@audit/application/realtime/access-signal"
import { InstanceSignals, SIGNALS_RECONNECTED } from "@audit/application/shared/signals"
import { isAccessChange } from "@audit/application/realtime/access-changes"
import { type DomainEvent, MembersChanged, RolesChanged, SessionsEnded } from "@audit/domain/events"
import type { UserId } from "@audit/domain/ids"
import { Effect, Fiber, type ManagedRuntime, Schema, Stream } from "effect"
import type { CollabServices } from "../collab/collab.ts"
import { Sessions } from "@audit/application/identity/sessions"
import { Authz } from "@audit/application/authz"
import { readableItems } from "@audit/application/components/services"
import type { Rights } from "@audit/domain/permissions"

/** Custom close code: the client should reconnect and re-authorise. */
export const CLOSE_ACCESS_CHANGED = 4403
const CLOSE_REASON = "access changed"
const SWEEP_MS = 60_000

export interface TrackedSocket {
  readonly userId: UserId
  readonly close: (code: number, reason: string) => void
  /** False when the session or access no longer allows the socket. Errors count as false. */
  readonly stillAllowed: () => Promise<boolean>
  /** Whether an access change (`isAccessChange`) can change what `stillAllowed` answers. */
  readonly recheckOn: (event: DomainEvent) => boolean
}

/**
 * For sockets that hold only a session: a session's validity changes with the member (handled by
 * `MembersChanged`) and with the workspace's security settings.
 */
export const sessionAccessChange = (event: DomainEvent): boolean =>
  event._tag === "WorkspaceUpdated"

export interface SocketTracker {
  /** Registers a socket. The returned function untracks it. */
  readonly track: (socket: TrackedSocket) => () => void
  /** Subscribes to access events and starts the periodic sweep. Resolves once subscribed. */
  start(): Promise<void>
  stop(): Promise<void>
}

/** The session behind a request's headers, or `None` when it is absent or invalid. */
export const resolveSession = (
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  headers: Headers,
) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const sessions = yield* Sessions
      return yield* sessions.resolve(headers).pipe(Effect.option)
    }),
  )

/**
 * Like `resolveSession`, for periodic rechecks of an open socket: it does not extend the session,
 * so an idle connection still runs into the idle timeout.
 */
export const recheckSession = (
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  headers: Headers,
) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const sessions = yield* Sessions
      return yield* sessions.resolveWithoutRefresh(headers).pipe(Effect.option)
    }),
  )

export const createSocketTracker = (
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  sweepMs = SWEEP_MS,
): SocketTracker => {
  const sockets = new Set<TrackedSocket>()
  let fiber: Fiber.Fiber<void, unknown> | undefined
  let sweeper: Timer | undefined

  const closeSocket = (socket: TrackedSocket) => {
    sockets.delete(socket)
    socket.close(CLOSE_ACCESS_CHANGED, CLOSE_REASON)
  }

  const closeUser = (userId: UserId) => {
    for (const socket of sockets) if (socket.userId === userId) closeSocket(socket)
  }

  const recheck = async (affected: (socket: TrackedSocket) => boolean) => {
    await Promise.all(
      [...sockets].filter(affected).map(async (socket) => {
        const allowed = await socket.stillAllowed().catch(() => false)
        if (!allowed && sockets.has(socket)) closeSocket(socket)
      }),
    )
  }

  const watch = (ready: PromiseWithResolvers<void>) =>
    Effect.gen(function* () {
      const bus = yield* EventBus
      const events = yield* bus.subscribe
      // Other instances' revocations; this instance's own arrive on the bus above.
      const signals = yield* Effect.serviceOption(InstanceSignals)
      if (signals._tag === "Some") {
        yield* signals.value.subscribe(ACCESS_SIGNAL, (data, origin) =>
          Effect.sync(() => {
            if (origin === "self") return
            const notice = data as AccessNotice
            if (notice.everyone) for (const socket of sockets) closeSocket(socket)
            else for (const userId of notice.userIds) closeUser(userId)
          }),
        )
        // Notices sent while the listener was away are lost: every socket is checked again.
        yield* signals.value.subscribe(SIGNALS_RECONNECTED, () =>
          Effect.promise(() => recheck(() => true)),
        )
      }
      ready.resolve()
      yield* events.pipe(
        Stream.runForEach((event) =>
          Effect.promise(async () => {
            if (Schema.is(MembersChanged)(event)) closeUser(event.userId)
            else if (Schema.is(RolesChanged)(event))
              for (const userId of event.userIds) closeUser(userId)
            else if (Schema.is(SessionsEnded)(event)) {
              if (event.userIds === null) for (const socket of sockets) closeSocket(socket)
              else for (const userId of event.userIds) closeUser(userId)
            } else if (isAccessChange(event)) await recheck((socket) => socket.recheckOn(event))
          }),
        ),
      )
    }).pipe(Effect.scoped)

  return {
    track(socket) {
      sockets.add(socket)
      return () => {
        sockets.delete(socket)
      }
    },

    async start() {
      const ready = Promise.withResolvers<void>()
      fiber = runtime.runFork(watch(ready))
      await ready.promise
      sweeper = setInterval(() => void recheck(() => true), sweepMs)
      sweeper.unref()
    },

    async stop() {
      clearInterval(sweeper)
      sweeper = undefined
      if (fiber !== undefined) await runtime.runPromise(Fiber.interrupt(fiber))
      fiber = undefined
      sockets.clear()
    },
  }
}

/** A person's hold on one request: it ends with the response or with their access. */
export interface RequestAccess {
  /** Fires when it ends. */
  readonly signal: AbortSignal
  /** Ends it once the person may no longer read any of these items; calls add to the list. */
  readonly endWhenUnreadable: (itemIds: ReadonlyArray<string>) => void
  /** `response`, its body ending with the hold; the hold ends at once for one without a body. */
  readonly bind: (response: Response) => Response
  /** Ends it (no response, or the handler failed). */
  readonly end: () => void
}

/** A person's rights as one comparable value: their role and each permission, per project too. */
const rightsKey = (rights: Rights | null): string | null =>
  rights === null
    ? null
    : JSON.stringify([
        rights.role,
        [...rights.workspace].toSorted(),
        [...rights.projects]
          .map(([projectId, permissions]) => [projectId, [...permissions].toSorted()] as const)
          .toSorted(([a], [b]) => a.localeCompare(b)),
      ])

const currentRights = (
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  userId: UserId,
) =>
  runtime.runPromise(
    Effect.map(
      Effect.flatMap(Authz, (authz) => authz.rights(userId)),
      rightsKey,
    ),
  )

/**
 * Reads the person's rights now; the answer tells whether they are still the same: their role,
 * workspace permissions and project permissions. A failed read counts as changed.
 */
export const rightsSnapshot = (
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  userId: UserId,
): (() => Promise<boolean>) => {
  const startedWith = currentRights(runtime, userId)
  // Compared later, where a failure counts as changed; it is never unhandled.
  startedWith.catch(() => undefined)
  return async () => (await currentRights(runtime, userId)) === (await startedWith)
}

/**
 * A person's hold on a component request, tracked like a socket from before the handler runs:
 * a deactivation, a role change or an ended session ends it at once. Every access change, the
 * reconnect of the instance signals and the sweep compare the person's rights with those the
 * request started under, so a change whose notice was lost still ends it, within a minute at most.
 * Items the route names (`endWhenUnreadable`) are checked at once and at the same moments. The
 * response ending or the client going away ends it too. A component's streamed answer (an
 * assistant's reply token by token), and the person's handle the route got, then never outlive
 * the access they were started under.
 */
export const trackAccess = (
  tracker: SocketTracker,
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  userId: UserId,
  request: Request,
): RequestAccess => {
  const controller = new AbortController()
  const ends: Array<() => void> = []
  const items = new Set<string>()
  const sameRights = rightsSnapshot(runtime, userId)
  const itemsReadable = async () =>
    items.size === 0 ||
    (await runtime.runPromise(readableItems(userId, [...items]))).length === items.size
  const end = () => {
    if (controller.signal.aborted) return
    untrack()
    request.signal.removeEventListener("abort", end)
    controller.abort()
    for (const close of ends) close()
  }
  const untrack = tracker.track({
    userId,
    close: end,
    stillAllowed: async () => {
      const current = await recheckSession(runtime, request.headers)
      return (
        current._tag === "Some" &&
        current.value.actor.userId === userId &&
        !current.value.twoFactorRequired &&
        (await sameRights()) &&
        (await itemsReadable())
      )
    },
    // Any access change may change the rights or items it holds.
    recheckOn: () => true,
  })
  if (request.signal.aborted) end()
  else request.signal.addEventListener("abort", end)
  return {
    signal: controller.signal,
    end,
    endWhenUnreadable: (itemIds) => {
      if (controller.signal.aborted) return
      for (const itemId of itemIds) items.add(itemId)
      void itemsReadable().then(
        (readable) => readable || end(),
        () => end(),
      )
    },
    bind: (response) => {
      const source = response.body
      if (source === null || controller.signal.aborted) {
        end()
        return source === null ? response : new Response(null, response)
      }
      const reader = source.getReader()
      // Reads only as the client reads, and a body that fails fails for the client too, instead
      // of ending as if it were complete.
      const body = new ReadableStream<Uint8Array>(
        {
          start(stream) {
            ends.push(() => {
              stream.close()
              void reader.cancel().catch(() => undefined)
            })
          },
          async pull(stream) {
            const chunk = await reader.read().catch((error: unknown) => {
              if (controller.signal.aborted) return undefined
              ends.length = 0
              stream.error(error)
              end()
              return undefined
            })
            if (chunk === undefined || controller.signal.aborted) return
            if (chunk.done) end()
            else stream.enqueue(chunk.value)
          },
          cancel(reason) {
            ends.length = 0
            end()
            return reader.cancel(reason)
          },
        },
        { highWaterMark: 0 },
      )
      return new Response(body, response)
    },
  }
}
