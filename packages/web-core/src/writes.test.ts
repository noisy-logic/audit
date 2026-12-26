import "../test/dom.ts"
import { expect, test } from "bun:test"
import { sendRequest, watchUnsentWrites } from "./writes.ts"

/** A `fetch` that records each request's options and answers when `finish` is called. */
const recorder = () => {
  const sent: Array<RequestInit | undefined> = []
  const finishes: Array<() => void> = []
  const send = ((_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(init)
    const { promise, resolve } = Promise.withResolvers<Response>()
    finishes.push(() => resolve(new Response(null)))
    return promise
  }) as typeof globalThis.fetch
  return { sent, send, finishAll: () => finishes.splice(0).forEach((finish) => finish()) }
}

/** Whether closing the page now would ask the person first. */
const closingWarns = () => {
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

test("a small write outlives the page and nothing warns on close; a read goes as it is", async () => {
  const { sent, send, finishAll } = recorder()
  const writes = [
    sendRequest(send, "/api/tasks/1", { method: "PATCH", body: '{"title":"Renamed"}' }),
    sendRequest(send, "/api/tasks/1"),
  ]
  expect(sent.map((init) => init?.keepalive)).toEqual([true, undefined])
  expect(closingWarns()).toBe(false)
  finishAll()
  await Promise.all(writes)
})

test("a write the browser cannot keep alive warns on close until it is done", async () => {
  const { sent, send, finishAll } = recorder()
  const form = new FormData()
  form.append("file", new Blob(["x"]))
  const big = "x".repeat(70 * 1024)
  const writes = [
    sendRequest(send, "/api/files", { method: "POST", body: form }),
    sendRequest(send, "/api/docs/1", { method: "POST", body: big }),
  ]
  expect(sent.map((init) => init?.keepalive)).toEqual([undefined, undefined])
  expect(closingWarns()).toBe(true)
  finishAll()
  await Promise.all(writes)
  expect(closingWarns()).toBe(false)
})

test("a change that has not been sent yet warns on close", () => {
  let paused = true
  const stop = watchUnsentWrites(() => paused)
  expect(closingWarns()).toBe(true)
  paused = false
  expect(closingWarns()).toBe(false)
  stop()
})
