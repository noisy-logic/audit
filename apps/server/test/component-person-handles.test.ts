/**
 * A person's handle never outlives what it came from: a request's handle ends with its response
 * (a streamed one included) or with the person's access, and the route's `signal` fires at that
 * moment; a delegation's handle ends when the delegation is revoked.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as identity from "@audit/application/identity/commands"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, eventually, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
let kept
let delegated
let streamSignal
const tryGrant = async (host, person) => {
  try {
    return { ok: await host.delegations.grant(person, "probe") }
  } catch (error) {
    return { error: String(error.message ?? error) }
  }
}
export default {
  activate: async (host) => {
    host.http.route("POST", "/keep", async ({ person, signal }) => {
      kept = person
      return Response.json({ during: await tryGrant(host, person), aborted: signal.aborted })
    })
    host.http.route("POST", "/use-kept", async () => Response.json(await tryGrant(host, kept)))
    host.http.route("POST", "/delegate", async ({ person }) => {
      const id = await host.delegations.grant(person, "later")
      delegated = await host.delegations.use(id)
      return Response.json({ id, before: await tryGrant(host, delegated) })
    })
    host.http.route("POST", "/use-delegated", async () => Response.json(await tryGrant(host, delegated)))
    host.http.route("POST", "/revoke", async ({ request }) => {
      try {
        await host.delegations.revoke((await request.json()).id)
        return Response.json({ ok: true })
      } catch (error) {
        return Response.json({ error: String(error.message ?? error) })
      }
    })
    host.http.route("GET", "/stream", async ({ person, signal }) => {
      kept = person
      streamSignal = signal
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("go\\n")) } }))
    })
    host.http.route("GET", "/stream-state", async () =>
      Response.json({ aborted: streamSignal?.aborted ?? null }),
    )
  },
}
`

let db: TestDatabase
let running: RunningServer
let origin: string
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let ownerCookie: string
let memberCookie: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const bundle = await buildCustom(db.config.componentsDir, "handles", SERVER)
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  expect(
    (await api.confirmed("/api/admin/components/install", ownerCookie, { file: bundle })).status,
  ).toBe(200)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

const body = async (response: Response) => (await response.json()) as Record<string, unknown>

test("a request's handle works during it and is refused once its response ended", async () => {
  const during = await body(await api.post("/api/components/handles/keep", memberCookie))
  expect(during).toMatchObject({ during: { ok: expect.any(String) }, aborted: false })
  const after = await body(await api.post("/api/components/handles/use-kept", ownerCookie))
  expect(String(after.error)).toContain("ended with the request it came from")
})

test("a delegation's handle is refused once the delegation is revoked", async () => {
  const given = await body(await api.post("/api/components/handles/delegate", memberCookie))
  expect(given.before).toMatchObject({ ok: expect.any(String) })
  expect(
    (await api.post(`/api/delegations/${String(given.id)}/revoke`, memberCookie)).status,
  ).toBeLessThan(300)
  const used = await body(await api.post("/api/components/handles/use-delegated", ownerCookie))
  expect(String(used.error)).toContain("revoked")
})

test("the component revokes a delegation it holds, and only one it holds", async () => {
  const given = await body(await api.post("/api/components/handles/delegate", memberCookie))
  expect(
    await body(await api.post("/api/components/handles/revoke", ownerCookie, { id: given.id })),
  ).toEqual({ ok: true })
  const used = await body(await api.post("/api/components/handles/use-delegated", ownerCookie))
  expect(String(used.error)).toContain("revoked")
  const listed = await body(await api.get("/api/delegations", memberCookie))
  expect(listed).toContainEqual(
    expect.objectContaining({ id: given.id, revokedAt: expect.any(String) }),
  )
  const unknown = await body(
    await api.post("/api/components/handles/revoke", ownerCookie, { id: crypto.randomUUID() }),
  )
  expect(String(unknown.error)).toContain("No such delegation")
})

test("a stream's signal fires and its handle ends when the person loses access", async () => {
  const response = await fetch(`${origin}/api/components/handles/stream`, {
    headers: { cookie: memberCookie, origin },
  })
  const reader = response.body!.getReader()
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("go\n")
  expect(await body(await api.get("/api/components/handles/stream-state", ownerCookie))).toEqual({
    aborted: false,
  })
  await runAs(db, owner.actor)(identity.deactivateMember.execute(member.userId))
  expect((await reader.read()).done).toBe(true)
  await eventually(async () =>
    (await body(await api.get("/api/components/handles/stream-state", ownerCookie))).aborted ===
    true
      ? true
      : undefined,
  )
})
