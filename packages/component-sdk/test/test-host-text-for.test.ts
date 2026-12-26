/**
 * As on the server, `host.items.textFor` answers only the items a person may read, live ones only,
 * and needs `content.read_all` like `text`.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import type { ComponentManifest } from "../src/manifest.ts"
import type { ComponentUser } from "../src/server.ts"
import { createTestHost, type TestHost } from "../src/testing.ts"

const manifest = (permissions: ComponentManifest["permissions"]): ComponentManifest => ({
  manifestVersion: 2,
  id: "notes",
  name: "Notes",
  version: "1.0.0",
  description: "Answers from notes",
  engines: { audit: "*" },
  permissions,
  contributes: { itemTypes: [{ name: "note", title: "Note", icon: "file" }] },
})

const mia: ComponentUser = {
  id: "00000000-0000-4000-8000-00000000000a",
  name: "Mia",
  email: "mia@example.test",
  role: "member",
  locale: "en",
}

let host: TestHost

beforeAll(async () => {
  host = await createTestHost({ manifest: manifest(["content.read_all"]), database: false })
  host.people.add(mia)
})

afterAll(() => host.close())

test("textFor keeps what the person may read and leaves deleted items out", async () => {
  const note = (title: string, restricted: boolean) =>
    host.items.create(host.self, {
      type: "note",
      title,
      parentId: crypto.randomUUID(),
      restricted,
    })
  const open = await note("Open", false)
  const secret = await note("Secret", true)
  const gone = await note("Gone", false)
  await host.items.remove(host.self, gone)

  expect((await host.items.text([open, secret, gone])).map((item) => item.id)).toEqual([
    open,
    secret,
    gone,
  ])
  expect((await host.items.textFor(mia.id, [open, secret, gone])).map((item) => item.id)).toEqual([
    open,
  ])
})

test("textFor needs content.read_all", async () => {
  const bare = await createTestHost({ manifest: manifest([]), database: false })
  try {
    bare.people.add(mia)
    await expect(bare.items.textFor(mia.id, [])).rejects.toThrow("content.read_all")
  } finally {
    await bare.close()
  }
})
