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

/**
 * `response` with a body that ends when the person's access does: tracked like a socket, so a
 * deactivation, a role change or an ended session closes it at once, and the sweep catches the rest.
 * A component's streamed answer (an assistant's reply token by token) then never outlives the
 * rights it was started under.
 */
export const endWithAccess = (
  tracker: SocketTracker,
  runtime: ManagedRuntime.ManagedRuntime<CollabServices, unknown>,
  userId: UserId,
  headers: Headers,
  response: Response,
): Response => {
  const source = response.body
  if (source === null) return response
  const reader = source.getReader()
  let untrack = () => {}
  let ended = false
  const end = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (ended) return
    ended = true
    untrack()
    controller.close()
    void reader.cancel().catch(() => undefined)
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      untrack = tracker.track({
        userId,
        close: () => end(controller),
        stillAllowed: async () => {
          const current = await recheckSession(runtime, headers)
          return (
            current._tag === "Some" &&
            current.value.actor.userId === userId &&
            !current.value.twoFactorRequired
          )
        },
        recheckOn: sessionAccessChange,
      })
    },
    async pull(controller) {
      const chunk = await reader.read().catch(() => ({ done: true as const, value: undefined }))
      if (ended) return
      if (chunk.done) end(controller)
      else controller.enqueue(chunk.value)
    },
    cancel(reason) {
      ended = true
      untrack()
      return reader.cancel(reason)
    },
  })
  return new Response(body, response)
}
