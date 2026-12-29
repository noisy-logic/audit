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
/** Set to keep the next subscription's `Hello` until `releaseHello` is called. */
let holdNext = false
let releaseHello: () => void = () => {}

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
      if (message._tag === "Interrupt") interrupted.push(String(message.requestId))
      if (message._tag !== "Request" || message.tag !== "realtime.subscribe") return
      subscriptions.push(message.payload ?? {})
      requestIds.push(String(message.id))
      if (dropNext) {
        dropNext = false
        ws.close(1011, "gone")
        subscribed.resolve()
        return
      }
      const hello = JSON.stringify({
        _tag: "Chunk",
        requestId: message.id,
        values: [{ _tag: "Hello", connectionId: boot, seq }],
      })
      if (holdNext) {
        holdNext = false
        releaseHello = () => ws.send(hello)
      } else ws.send(hello)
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
  server.stop(true)
})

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

test("a page that read its data before it followed its scope is told what happened in between", async () => {
  stop()
  await Bun.sleep(100)
  const queryClient = new QueryClient()
  queryClient.setQueryData(chatKeys.channels, [])
  boot = "boot-9"
  // The board was read at 40; right after, someone moved a card of it: the server stands at 41.
  notePosition("boot-9:40")
  seq = 41
  subscriptions.length = 0
  subscribed = Promise.withResolvers<void>()
  // The app starts with the workspace alone: the board's events are not its own yet.
  stop = startRealtime(queryClient, protocol)
  await subscribed.promise
  await Bun.sleep(50)

  // The board is drawn and follows its project.
  subscribed = Promise.withResolvers<void>()
  const release = subscribeScopes(["project:01a2bed4-66e1-7676-b9a5-e05cc251b9dd"])
  await subscribed.promise
  expect(subscriptions.at(-1)?.resume).toEqual({ connectionId: "boot-9", lastSeq: 40 })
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
