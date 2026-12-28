/**
 * Writes outlive the page that sends them. A request the browser has sent is cancelled when the
 * page closes or reloads, unless it is `keepalive`: every write whose body the browser lets go
 * that way (64 KiB at most, counted over all such requests in flight) is sent so and finishes
 * after the page is gone. A write that cannot be (a file, a large body), and one that has not left
 * the browser yet (a change waiting for the connection), keeps the browser's own "Leave site?"
 * warning up until it is done.
 */

import { discardPreloaded } from "./preload.ts"

/** What the browser lets `keepalive` requests carry at once, bodies counted together. */
const KEEPALIVE_BYTES = 64 * 1024

let keptAlive = 0
/** Writes on their way that closing the page would cancel. */
let exposed = 0
/** Ways to learn that a write has not been sent yet, such as a paused mutation. */
const unsent = new Set<() => boolean>()
let listening = false

const encoder = new TextEncoder()

/** The size of a body the browser can send with `keepalive`; `undefined` when it cannot. */
const keepaliveSize = (body: BodyInit | null | undefined): number | undefined => {
  if (body === null || body === undefined) return 0
  if (typeof body === "string") return encoder.encode(body).byteLength
  if (body instanceof URLSearchParams) return encoder.encode(body.toString()).byteLength
  if (body instanceof Blob) return body.size
  if (body instanceof ArrayBuffer) return body.byteLength
  if (ArrayBuffer.isView(body)) return body.byteLength
  // Form data and streams: the browser does not send them as `keepalive`.
  return undefined
}

const pending = () => exposed > 0 || [...unsent].some((check) => check())

const warn = (event: BeforeUnloadEvent) => {
  if (!pending()) return
  event.preventDefault()
  // Browsers that predate `preventDefault` here read this instead.
  event.returnValue = ""
}

const listen = () => {
  if (listening || typeof window === "undefined") return
  listening = true
  window.addEventListener("beforeunload", warn)
}

const isWrite = (input: RequestInfo | URL, init: RequestInit | undefined) => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS"
}

/**
 * `fetch` for every request of the app: reads go as they are, writes go `keepalive` when their body
 * allows it, else under the warning while they are on their way.
 */
export const sendRequest = (
  send: typeof globalThis.fetch,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> => {
  if (!isWrite(input, init)) return send(input, init)
  // What the boot script read may predate this write; a later read must ask the server.
  discardPreloaded()
  const size = input instanceof Request ? undefined : keepaliveSize(init?.body)
  if (size !== undefined && keptAlive + size <= KEEPALIVE_BYTES) {
    keptAlive += size
    return send(input, { ...init, keepalive: true }).finally(() => {
      keptAlive -= size
    })
  }
  listen()
  exposed += 1
  return send(input, init).finally(() => {
    exposed -= 1
  })
}

/**
 * Counts writes `check` knows of that have not been sent (a mutation paused until the connection
 * is back) as on their way, so closing the page warns about them too.
 */
export const watchUnsentWrites = (check: () => boolean) => {
  listen()
  unsent.add(check)
  return () => {
    unsent.delete(check)
  }
}
