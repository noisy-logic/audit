import "../../test/dom.ts"
import { afterAll, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import { Layer } from "effect"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { chatKeys } from "../chat/queries.ts"
import { chatRealtime } from "../chat/realtime.ts"
import { registerRealtimeFeature } from "./cache.ts"
import { notePosition } from "./position.ts"
import { subscribeScopes } from "./scopes.ts"
// Loaded after dom.ts: the realtime module reads `window` when it is evaluated.
const { joinPresence, startRealtime } = await import("./connection.ts")

// The chat part keeps the channel list live: a connection that cannot resume refetches it.
const removeChat = registerRealtimeFeature(chatRealtime)

interface Subscribe {
  readonly scopes?: ReadonlyArray<string>
  readonly resume?: { readonly connectionId: string; readonly lastSeq: number }
}

/**
 * A stand-in realtime server speaking Effect RPC's JSON protocol: it answers each subscription
 * with a `Hello` from the current server start and records the position each one resumes from.
 */
let boot = "boot-1"
let seq = 52
const subscriptions: Array<Subscribe> = []
let subscribed = Promise.withResolvers<void>()
/** Set to end the next subscription before its `Hello`, as a socket error or an abort would. */
let dropNext = false
const sockets = new Set<Bun.ServerWebSocket<unknown>>()
let refusedJoins = 0
/** Sockets opened, subscription requests by id, and the ids the client stopped. */
let opened = 0
const requestIds: Array<string> = []
const interrupted: Array<string> = []
/** Set to keep the next subscription's `Hello`, and all after it, until `releaseHello` is called. */
let holdNext = false
let releaseHello: () => void = () => {}

/** A subscription the server still serves; `held` keeps what it was sent while `holdNext` holds. */
interface Live {
  readonly id: string
  readonly ws: Bun.ServerWebSocket<unknown>
  readonly scopes: ReadonlyArray<string>
  held: Array<string> | undefined
}
const live = new Map<string, Live>()
/** The events published since this server start, each with its scope, for replays. */
const log: Array<{ readonly seq: number; readonly scope: string }> = []

const chunk = (requestId: string, value: unknown) =>
  JSON.stringify({ _tag: "Chunk", requestId: Number(requestId), values: [value] })
/** Event `n` names itself in its `userId`, so the client's handler can tell which it applied. */
const userOf = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`
const eventOf = (n: number) => ({
  _tag: "Event",
  seq: n,
  event: {
    _tag: "PreferencesChanged",
    entityId: null,
    projectId: null,
    actorId: null,
    version: null,
    userId: userOf(n),
  },
})
const send = (subscription: Live, message: string) => {
  if (subscription.held === undefined) subscription.ws.send(message)
  else subscription.held.push(message)
}

/** Publishes the next event in `scope` to every subscription that follows it, as the server does. */
const publish = (scope: string) => {
  seq += 1
  log.push({ seq, scope })
  for (const subscription of live.values()) {
    if (subscription.scopes.includes(scope))
      send(subscription, chunk(subscription.id, eventOf(seq)))
  }
}

/** The events the client applied, by sequence, in the order it applied them. */
const applied: Array<number> = []
const removeRecorder = registerRealtimeFeature({
  events: {
    PreferencesChanged: {
      apply: (_, event) => {
        applied.push(Number(event.userId.slice(-12)))
      },
    },
  },
})

const server = Bun.serve({
  port: 0,
  fetch: (request, bun) =>
    bun.upgrade(request) ? undefined : new Response("not a socket", { status: 400 }),
  websocket: {
    open: (ws) => {
      opened += 1
      sockets.add(ws)
    },
    close: (ws) => {
      sockets.delete(ws)
      for (const [id, subscription] of live) if (subscription.ws === ws) live.delete(id)
    },
    message: (ws, raw) => {
      const message = JSON.parse(String(raw)) as {
        readonly _tag: string
        readonly id?: string
        readonly tag?: string
        readonly requestId?: string
        readonly payload?: Subscribe
      }
      if (message._tag === "Ping") ws.send(JSON.stringify({ _tag: "Pong" }))
      // Who is there: refused, as for an item that was deleted.
      if (message._tag === "Request" && message.tag === "presence.join") {
        refusedJoins++
        ws.send(
          JSON.stringify({
            _tag: "Exit",
            requestId: message.id,
            exit: {
              _tag: "Failure",
              cause: [{ _tag: "Fail", error: { _tag: "Unauthorized", message: "gone" } }],
            },
          }),
        )
        return
      }
      if (message._tag === "Interrupt") {
        interrupted.push(String(message.requestId))
        live.delete(String(message.requestId))
      }
      if (message._tag !== "Request" || message.tag !== "realtime.subscribe") return
      const payload = message.payload ?? {}
      const id = String(message.id)
      subscriptions.push(payload)
      requestIds.push(id)
      if (dropNext) {
        dropNext = false
        ws.close(1011, "gone")
        subscribed.resolve()
        return
      }
      // What it missed in its scopes since its position, then `Hello`, then what comes after.
      const subscription: Live = {
        id,
        ws,
        scopes: payload.scopes ?? [],
        held: holdNext ? [] : undefined,
      }
      live.set(id, subscription)
      const from = payload.resume?.connectionId === boot ? payload.resume.lastSeq : undefined
      for (const event of log) {
        if (from !== undefined && event.seq > from && subscription.scopes.includes(event.scope)) {
          send(subscription, chunk(id, eventOf(event.seq)))
        }
      }
      send(subscription, chunk(id, { _tag: "Hello", connectionId: boot, seq }))
      if (holdNext) {
        holdNext = false
        releaseHello = () => {
          const held = subscription.held ?? []
          subscription.held = undefined
          for (const sent of held) ws.send(sent)
        }
      }
      subscribed.resolve()
    },
  },
})

const protocol = RpcClient.layerProtocolSocket().pipe(
  Layer.provide([
    RpcSerialization.layerJson,
    Layer.effect(Socket.Socket, Socket.makeWebSocket(`ws://localhost:${server.port}/rpc`)).pipe(
      Layer.provide(Socket.layerWebSocketConstructorGlobal),
    ),
  ]),
)

/** Resolves once the cached channel list is marked stale: the live queries refetch. */
const invalidated = (queryClient: QueryClient) =>
  new Promise<void>((resolve) => {
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      if (queryClient.getQueryState(chatKeys.channels)?.isInvalidated !== true) return
      unsubscribe()
      resolve()
    })
  })

let stop: () => void = () => {}
afterAll(() => {
  stop()
  removeChat()
  removeRecorder()
  server.stop(true)
})

/**
 * Waits for messages over a real socket, which no fake clock drives. The tests check `applied`
 * after another 50 ms too: what is under test is that nothing more arrives.
 */
const until = async (done: () => boolean) => {
  for (let wait = 0; wait < 100 && !done(); wait += 1) await Bun.sleep(20)
}

/** Stops the client, then starts it again on a server start `bootId` that stands at `at`. */
const startAgain = async (bootId: string, at: number) => {
  stop()
  // The previous test's socket says its last words first.
  await Bun.sleep(100)
  const queryClient = new QueryClient()
  queryClient.setQueryData(chatKeys.channels, [])
  boot = bootId
  seq = at
  log.length = 0
  applied.length = 0
  subscriptions.length = 0
  requestIds.length = 0
  interrupted.length = 0
  subscribed = Promise.withResolvers<void>()
  const socketsBefore = opened
  stop = startRealtime(queryClient, protocol)
  await subscribed.promise
  await invalidated(queryClient)
  return { socketsOpened: () => opened - socketsBefore }
}

const PROJECT = "project:01a2bed4-66e1-7676-b9a5-e05cc251b9df"
const TASK = "entity:01a2bed4-66e1-7676-b9a5-e05cc251b9e0"

// A real socket and the client's real reconnect backoff (two seconds after the first drop):
// the restart is what is under test, so the clock is not faked.
test("after a server restart, a response that beats the socket does not stand in for a resync", async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(chatKeys.channels, [])
  stop = startRealtime(queryClient, protocol)
  // The first connection has nothing to resume from: it refetches once, then the cache is current.
  await invalidated(queryClient)
  queryClient.setQueryData(chatKeys.channels, [])

  // The server restarts. A message posted while the client backs off is event 1 of the new start;
  // an API response read after it (position 3) arrives before the socket reconnects.
  subscribed = Promise.withResolvers<void>()
  boot = "boot-2"
  seq = 3
  const refetched = invalidated(queryClient)
  for (const socket of sockets) socket.close(1012, "restart")
  notePosition("boot-2:3")
  await subscribed.promise

  // Resuming from the response would replay nothing before 3 and bring no resync: the message
  // posted in the gap would never show. The connection resumes from nothing and refetches.
  expect(subscriptions.map((subscription) => subscription.resume)).toEqual([undefined, undefined])
  await refetched
}, 15_000)

// Real sockets and backoff (two, then four seconds), as above.
test("after a server restart, an attempt that ends before its Hello still leaves the resync to the next", async () => {
  stop()
  const queryClient = new QueryClient()
  queryClient.setQueryData(chatKeys.channels, [])
  boot = "boot-3"
  seq = 10
  subscriptions.length = 0
  subscribed = Promise.withResolvers<void>()
  stop = startRealtime(queryClient, protocol)
  await subscribed.promise
  await invalidated(queryClient)
  queryClient.setQueryData(chatKeys.channels, [])

  // The server restarts; the first attempt after it ends before its `Hello`.
  subscribed = Promise.withResolvers<void>()
  boot = "boot-4"
  seq = 2
  dropNext = true
  for (const socket of sockets) socket.close(1012, "restart")
  notePosition("boot-4:2")
  await subscribed.promise

  // A response read meanwhile must not become the next attempt's resume point.
  subscribed = Promise.withResolvers<void>()
  const refetched = invalidated(queryClient)
  notePosition("boot-4:5")
  await subscribed.promise
  expect(subscriptions.map((subscription) => subscription.resume)).toEqual([
    undefined,
    undefined,
    undefined,
  ])
  await refetched
}, 20_000)

// A real socket, as above: what is under test is that a navigation keeps it.
test("a change of scopes is made on the open socket, and the old subscription stops after the new one's Hello", async () => {
  stop()
  // The previous test's socket says its last words first.
  await Bun.sleep(100)
  const queryClient = new QueryClient()
  queryClient.setQueryData(chatKeys.channels, [])
  boot = "boot-5"
  seq = 20
  subscriptions.length = 0
  requestIds.length = 0
  interrupted.length = 0
  subscribed = Promise.withResolvers<void>()
  const socketsBefore = opened
  stop = startRealtime(queryClient, protocol)
  await subscribed.promise
  await invalidated(queryClient)

  // A page that follows a project mounts: the new set is subscribed beside the old one, on the
  // same socket, from where the old one stands.
  subscribed = Promise.withResolvers<void>()
  holdNext = true
  const release = subscribeScopes(["project:01a2bed4-66e1-7676-b9a5-e05cc251b9df"])
  await subscribed.promise
  expect(opened - socketsBefore).toBe(1)
  expect(subscriptions.at(-1)?.scopes).toContain("project:01a2bed4-66e1-7676-b9a5-e05cc251b9df")
  expect(subscriptions.at(-1)?.resume).toEqual({ connectionId: "boot-5", lastSeq: 20 })
  // Until the new one answers, the old one keeps delivering: nothing falls between the two.
  await Bun.sleep(200)
  expect(interrupted).toEqual([])

  releaseHello()
  for (let wait = 0; wait < 50 && interrupted.length === 0; wait += 1) await Bun.sleep(20)
  expect(interrupted).toEqual([requestIds[0]!])
  expect(opened - socketsBefore).toBe(1)
  release()
}, 15_000)

test("an event published while the scopes change is applied once", async () => {
  await startAgain("boot-6", 30)
  holdNext = true
  subscribed = Promise.withResolvers<void>()
  const release = subscribeScopes([PROJECT])
  await subscribed.promise

  // Both subscriptions follow the workspace: the old one delivers event 31 at once, the new one
  // after its `Hello`, which it was answered with before 31 happened.
  publish("workspace")
  await until(() => applied.length === 1)
  releaseHello()
  await until(() => interrupted.length === 1)
  publish(PROJECT)
  await until(() => applied.includes(32))
  await Bun.sleep(50)
  expect(applied).toEqual([31, 32])
  release()
}, 15_000)

test("a scope given up while others stay keeps the socket, and each event is applied once", async () => {
  const project = subscribeScopes([PROJECT])
  const task = subscribeScopes([TASK])
  const { socketsOpened } = await startAgain("boot-7", 40)
  expect(subscriptions.at(-1)?.scopes).toEqual(expect.arrayContaining([PROJECT, TASK]))

  // The task closes; its project stays open.
  holdNext = true
  subscribed = Promise.withResolvers<void>()
  task()
  await subscribed.promise
  expect(subscriptions.at(-1)?.scopes).toContain(PROJECT)
  expect(subscriptions.at(-1)?.scopes).not.toContain(TASK)
  expect(subscriptions.at(-1)?.resume).toEqual({ connectionId: "boot-7", lastSeq: 40 })

  // Until the new subscription says `Hello`, the old one delivers both scopes.
  publish(TASK)
  publish(PROJECT)
  await until(() => applied.length === 2)
  releaseHello()
  await until(() => interrupted.length === 1)
  expect(interrupted).toEqual([requestIds.at(-2)!])
  // The task's events stop; the project's go on, each once.
  publish(TASK)
  publish(PROJECT)
  await until(() => applied.includes(44))
  await Bun.sleep(50)
  expect(applied).toEqual([41, 42, 44])
  expect(socketsOpened()).toBe(1)
  project()
}, 15_000)

// The client's real reconnect backoff (two seconds), as above.
test("a socket that drops while the scopes change loses nothing and applies nothing twice", async () => {
  await startAgain("boot-8", 50)
  holdNext = true
  subscribed = Promise.withResolvers<void>()
  const release = subscribeScopes([PROJECT])
  await subscribed.promise

  // Event 51 is the project's, so only the new subscription has it, after a `Hello` it never
  // gets. Event 52 is the workspace's: the old one applies it at once.
  publish(PROJECT)
  publish("workspace")
  await until(() => applied.length === 1)
  expect(applied).toEqual([52])

  subscribed = Promise.withResolvers<void>()
  for (const socket of sockets) socket.close(1012, "gone")
  await subscribed.promise
  // The new set covers only what the old one did before the change: the next socket resumes
  // from there, and gets 51 without 52 again.
  expect(subscriptions.at(-1)?.resume).toEqual({ connectionId: "boot-8", lastSeq: 50 })
  expect(subscriptions.at(-1)?.scopes).toContain(PROJECT)
  await until(() => applied.length === 2)
  publish(PROJECT)
  await until(() => applied.includes(53))
  await Bun.sleep(50)
  expect(applied).toEqual([52, 51, 53])
  release()
}, 15_000)

test("a page that read its data before it followed its scope hears what happened in between", async () => {
  stop()
  await Bun.sleep(100)
  const queryClient = new QueryClient()
  queryClient.setQueryData(chatKeys.channels, [])
  boot = "boot-9"
  seq = 40
  log.length = 0
  applied.length = 0
  subscriptions.length = 0
  subscribed = Promise.withResolvers<void>()
  // The board is read; right after, someone moves a card of it.
  notePosition("boot-9:40")
  const board = "project:01a2bed4-66e1-7676-b9a5-e05cc251b9dd"
  publish(board)
  // The app starts with the workspace alone: the board's events are not its own yet.
  stop = startRealtime(queryClient, protocol)
  await subscribed.promise
  await Bun.sleep(50)
  expect(applied).toEqual([])

  // The board is drawn and follows its project.
  subscribed = Promise.withResolvers<void>()
  const release = subscribeScopes([board])
  await subscribed.promise
  await Bun.sleep(50)
  expect(subscriptions.at(-1)?.resume).toEqual({ connectionId: "boot-9", lastSeq: 40 })
  expect(applied).toEqual([41])
  release()
}, 15_000)

test("being refused who else is there does not end the connection its events come on", async () => {
  stop()
  await Bun.sleep(100)
  const queryClient = new QueryClient()
  boot = "boot-10"
  seq = 60
  subscriptions.length = 0
  refusedJoins = 0
  const release = joinPresence("entity:01a2bed4-66e1-7676-b9a5-e05cc251b9dd")
  subscribed = Promise.withResolvers<void>()
  stop = startRealtime(queryClient, protocol)
  await subscribed.promise
  // Longer than the first reconnect's two seconds.
  await Bun.sleep(2_600)
  expect(refusedJoins).toBe(1)
  expect(subscriptions.length).toBe(1)
  release()
}, 15_000)
