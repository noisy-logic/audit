import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD, setupWorkspace, type Person } from "@audit/testkit/fixtures"
import { type RunningServer, startServer } from "../src/main.ts"

let db: TestDatabase
let running: RunningServer
let origin: string
let owner: Person

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

const signIn = async (): Promise<string> => {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email: owner.email, password: PASSWORD }),
  })
  expect(response.status).toBe(200)
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")
}

/** Makes every session of the owner look as if it was last used `age` ago (`updated_at`). */
const lastUsed = (age: string) =>
  db.superuser`
    update session
    set updated_at = now() - ${age}::interval
    where user_id = ${owner.userId}`

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer({ ...db.config, port, url: new URL(origin) })
  owner = await setupWorkspace(db)
  await db.superuser`
    update workspace set settings = coalesce(settings, '{}'::jsonb) || '{"idleDays": 1}'::jsonb`
}, 60_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("session idle timeout", () => {
  test("a session idle past the timeout is refused, even after the client reads it", async () => {
    const cookie = await signIn()
    expect((await fetch(`${origin}/api/me`, { headers: { cookie, origin } })).status).toBe(200)
    await lastUsed("2 days")
    // The web client reads its session through Better Auth before calling the API.
    const read = await fetch(`${origin}/api/auth/get-session`, { headers: { cookie, origin } })
    await read.body?.cancel()
    const response = await fetch(`${origin}/api/me`, { headers: { cookie, origin } })
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ _tag: "Unauthorized" })
  })

  test("a session in use is kept and its activity recorded", async () => {
    const cookie = await signIn()
    await lastUsed("2 hours")
    expect((await fetch(`${origin}/api/me`, { headers: { cookie, origin } })).status).toBe(200)
    const [row] = await db.superuser`
      select max(updated_at) > now() - interval '1 minute' as fresh
      from session where user_id = ${owner.userId}`
    expect(row.fresh).toBe(true)
  })
})

describe("last seen", () => {
  test("admins see when a member last used the app, kept after they sign out", async () => {
    const cookie = await signIn()
    await lastUsed("2 hours")
    expect((await fetch(`${origin}/api/me`, { headers: { cookie, origin } })).status).toBe(200)
    await db.superuser`delete from session where user_id = ${owner.userId}`
    const fresh = await signIn()
    await db.superuser`update session set updated_at = now() - interval '20 hours' where user_id = ${owner.userId}`
    const response = await fetch(`${origin}/api/members`, { headers: { cookie: fresh, origin } })
    expect(response.status).toBe(200)
    const members = (await response.json()) as ReadonlyArray<{
      userId: string
      lastSeenAt: string | null
    }>
    const seen = members.find((member) => member.userId === owner.userId)?.lastSeenAt
    expect(seen).not.toBeNull()
    expect(Date.now() - Date.parse(seen ?? "")).toBeLessThan(60_000)
  })
})
