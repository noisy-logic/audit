/**
 * Extension points: one component owns a service (`provides`), many implement it (`implements`),
 * and the owner lists the running implementations. A person's handle the owner passes arrives as
 * the implementer's own handle for that person, from the same request: the implementer acts as
 * them through its own host, with their rights, and an assistant's handle keeps the assistant's
 * shorter list there.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const OWNER = `
const ref = { id: "hub.tools", extension: true }
const attempt = async (work) => {
  try {
    return { ok: await work() }
  } catch (error) {
    return { error: String(error.message ?? error) }
  }
}
export default {
  register: (host) => {
    host.services.provide({ id: "hub.tools", version: "1.0.0" }, { ping: async () => "pong" })
    host.http.route("POST", "/run", async ({ request, person }) => {
      const { assistant } = await request.json()
      const as = assistant ? person.assistant() : person
      const results = {}
      for (const { componentId, service } of host.services.implementations(ref)) {
        results[componentId] = {
          whoami: await attempt(() => service.whoami(as)),
          grant: await attempt(() => service.grant(as)),
          promote: await attempt(() => service.promote(as)),
        }
      }
      return Response.json(results)
    })
  },
}
`

const IMPLEMENTER = `
const attempt = async (work) => {
  try {
    return await work()
  } catch (error) {
    throw new Error(String(error.message ?? error))
  }
}
export default {
  register: (host) => {
    host.services.implement({ id: "hub.tools", extension: true }, {
      whoami: async (person) => ({ kind: person.kind, userId: person.userId }),
      grant: (person) => attempt(() => host.delegations.grant(person, "from the hub")),
      promote: (person) => attempt(() => host.delegations.grant(person.assistant(), "promoted")),
    })
  },
}
`

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let ownerCookie: string
let memberCookie: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const hub = await buildCustom(db.config.componentsDir, "hub", OWNER, {
    permissions: ["assistant"],
    provides: { "hub.tools": "1.0.0" },
  })
  const tools = await buildCustom(db.config.componentsDir, "tools", IMPLEMENTER, {
    permissions: [],
    implements: { "hub.tools": "^1.0.0" },
  })
  const tooNew = await buildCustom(db.config.componentsDir, "tools-next", IMPLEMENTER, {
    permissions: [],
    implements: { "hub.tools": "^2.0.0" },
  })
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  for (const bundle of [hub, tools, tooNew]) {
    expect((await api.install(bundle, ownerCookie)).status).toBe(200)
  }
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

const run = async (assistant: boolean) =>
  (await (await api.post("/api/components/hub/run", memberCookie, { assistant })).json()) as Record<
    string,
    Record<string, { ok?: unknown; error?: string }>
  >

test("the owner reaches each implementation whose range accepts its version, as the person", async () => {
  const results = await run(false)
  // `tools-next` was written for version 2: it is not listed.
  expect(Object.keys(results)).toEqual(["tools"])
  expect(results.tools?.whoami).toEqual({ ok: { kind: "person", userId: member.userId } })
  // The implementer acts as the person through its own host.
  expect(results.tools?.grant?.ok).toEqual(expect.any(String))
  // A person's handle does not become the assistant where the permission is missing.
  expect(results.tools?.promote?.error).toContain("assistant permission")
})

test("an assistant's handle crosses as the assistant, with its shorter list", async () => {
  const results = await run(true)
  expect(results.tools?.whoami).toEqual({ ok: { kind: "assistant", userId: member.userId } })
  // Giving delegations is not on the assistant's list, wherever its handle went.
  expect(results.tools?.grant?.error).toContain("may not run")
})

test("a component that stops leaves the list", async () => {
  expect(
    (await api.confirmed("/api/admin/components/tools/disable", ownerCookie)).status,
  ).toBeLessThan(300)
  expect(await run(false)).toEqual({})
})
