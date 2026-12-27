/**
 * The test host refuses network calls inside `host.transaction` and `host.db.transaction`, as
 * they would hold a database connection on the server, and nowhere else.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import type { ComponentManifest } from "../src/manifest.ts"
import { createTestHost, type TestHost } from "../src/testing.ts"

const manifest: ComponentManifest = {
  manifestVersion: 2,
  id: "net",
  name: "Net",
  version: "1.0.0",
  description: "Calls out",
  engines: { audit: "*" },
  permissions: [],
}

/** As another test file may have kept it from before any test host existed. */
const plainFetch = globalThis.fetch

let host: TestHost
let server: ReturnType<typeof Bun.serve>
const call = () => fetch(server.url).then((response) => response.text())

beforeAll(async () => {
  server = Bun.serve({ port: 0, fetch: () => new Response("ok") })
  host = await createTestHost({ manifest, database: false })
  host.dns.set("api.example", ["93.184.216.34"])
})

afterAll(async () => {
  await host.close()
  await server.stop()
})

test("fetch and host.net inside either transaction are refused, pointing to the guide", async () => {
  for (const open of [
    (body: () => Promise<unknown>) => host.transaction(body),
    (body: () => Promise<unknown>) => host.db.transaction(body),
  ]) {
    await expect(open(call)).rejects.toThrow(/inside host\.(db\.)?transaction.*server-api\.md/)
    await expect(open(() => host.net.resolvePublic("api.example"))).rejects.toThrow(
      /host\.net\.resolvePublic inside/,
    )
  }
})

test("a test that puts another fetch in place, or the first one back, does not lift the refusal", async () => {
  const before = globalThis.fetch
  const own = Object.assign(async () => new Response("own"), { preconnect: before.preconnect })
  try {
    for (const replacement of [own, plainFetch]) {
      globalThis.fetch = replacement
      await expect(host.transaction(call)).rejects.toThrow(/fetch inside host\.transaction/)
      expect(await call()).toBe(replacement === own ? "own" : "ok")
    }
  } finally {
    globalThis.fetch = before
  }
})

test("work started before or after a transaction, or elsewhere, still reaches the network", async () => {
  const { promise: release, resolve } = Promise.withResolvers<void>()
  // Started before, and still waiting while the transaction runs.
  const before = release.then(call)
  await host.transaction(async () => {
    resolve()
    await before
  })
  expect(await before).toBe("ok")
  expect(await call()).toBe("ok")
  expect(await host.net.resolvePublic("api.example")).toEqual(["93.184.216.34"])
})
