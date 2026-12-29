import "../test/dom.ts"
import { afterEach, expect, test } from "bun:test"
import { callApi } from "./api.ts"

const real = globalThis.fetch
afterEach(() => {
  globalThis.fetch = real
})

test("once a group is here, an endpoint's first call sends its request before the page can close", async () => {
  const sent: Array<string> = []
  globalThis.fetch = ((input: RequestInfo | URL) => {
    sent.push(new URL(String(input instanceof Request ? input.url : input)).pathname)
    return Promise.resolve(Response.json({ unread: 0 }))
  }) as typeof globalThis.fetch
  await callApi((api) => api.notifications.unreadCount())
  expect(sent).toEqual(["/api/notifications/unread-count"])

  globalThis.fetch = ((input: RequestInfo | URL) => {
    sent.push(new URL(String(input instanceof Request ? input.url : input)).pathname)
    return Promise.resolve(new Response(null, { status: 204 }))
  }) as typeof globalThis.fetch
  const writing = callApi((api) => api.notifications.readAll())
  // Nothing was awaited: a reload in this very moment keeps the write.
  expect(sent.at(-1)).toBe("/api/notifications/read-all")
  await writing
})
