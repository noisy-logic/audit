import { afterAll, beforeAll, expect, test } from "bun:test"
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"
import { join } from "node:path"
import server from "../src/server.ts"

const dir = join(import.meta.dir, "..")
let host: TestHost

beforeAll(async () => {
  host = await createTestHost({
    manifest: await readManifest(dir),
    migrations: join(dir, "migrations"),
  })
  await host.start(server)
})

afterAll(() => host.close())

test("greets the person and counts their visits", async () => {
  const mia = member("Mia")
  host.people.add(mia)
  const first = await host.call(mia, "GET", "/greeting")
  expect(await first.json()).toEqual({ text: "Hello, Mia!", visits: 1 })

  await host.changeSettings({ scope: "workspace" }, { greeting: "Welcome" })
  const second = await host.call(mia, "GET", "/greeting")
  expect(await second.json()).toEqual({ text: "Welcome, Mia!", visits: 2 })
})
