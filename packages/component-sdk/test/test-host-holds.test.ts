/**
 * As on the server, a route's streamed answer ends once the person may no longer read an item the
 * route named with `endWhenUnreadable`, and its `signal` fires with it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import type { ComponentManifest } from "../src/manifest.ts"
import type { ComponentUser } from "../src/server.ts"
import { createTestHost, type TestHost } from "../src/testing.ts"

const manifest: ComponentManifest = {
  manifestVersion: 2,
  id: "holds",
  name: "Holds",
  version: "1.0.0",
  description: "Streams from items",
  engines: { audit: "*" },
  permissions: [],
  contributes: { itemTypes: [{ name: "note", title: "Note", icon: "file" }] },
}

const mia: ComponentUser = {
  id: "00000000-0000-4000-8000-00000000000a",
  name: "Mia",
  email: "mia@example.test",
  role: "member",
  locale: "en",
}

let host: TestHost
let signal: AbortSignal | undefined

beforeAll(async () => {
  host = await createTestHost({ manifest, database: false })
  host.people.add(mia)
  host.http.route("GET", "/stream", async (request) => {
    request.endWhenUnreadable([request.query.get("id") ?? ""])
    signal = request.signal
    return new Response(
      new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("go")) }),
    )
  })
})

afterAll(() => host.close())

test("a stream ends when the person loses an item it was opened for", async () => {
  const itemId = await host.items.create(host.self, {
    type: "note",
    title: "Plan",
    parentId: crypto.randomUUID(),
    restricted: true,
  })
  await host.items.grant(host.self, itemId, { userId: mia.id }, "viewer")
  const reader = (await host.call(mia, "GET", `/stream?id=${itemId}`)).body!.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("go")
  expect(signal?.aborted).toBe(false)
  await host.items.revoke(host.self, itemId, { userId: mia.id })
  expect((await reader.read()).done).toBe(true)
  expect(signal?.aborted).toBe(true)
})
