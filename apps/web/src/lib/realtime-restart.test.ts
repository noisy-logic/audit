import "../../test/dom.ts"
import { afterAll, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/react-query"
import { Layer } from "effect"
import { RpcClient, RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { chatKeys } from "./chat.ts"
import { notePosition } from "./realtime-position.ts"
// Loaded after dom.ts: the realtime module reads `window` when it is evaluated.
const { startRealtime } = await import("./realtime.ts")

interface Subscribe {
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
const sockets = new Set<Bun.ServerWebSocket<unknown>>()

const server = Bun.serve({
  port: 0,
  fetch: (request, bun) =>
    bun.upgrade(request) ? undefined : new Response("not a socket", { status: 400 }),
  websocket: {
    open: (ws) => {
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
        readonly payload?: Subscribe
      }
      if (message._tag === "Ping") ws.send(JSON.stringify({ _tag: "Pong" }))
      if (message._tag !== "Request" || message.tag !== "realtime.subscribe") return
      subscriptions.push(message.payload ?? {})
      ws.send(
        JSON.stringify({
          _tag: "Chunk",
          requestId: message.id,
          values: [{ _tag: "Hello", connectionId: boot, seq }],
        }),
      )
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
