/**
 * Switching the sign-in provider while people work, and what a provider that is down does to
 * them: through HTTP, `/rpc` and `/collab`, on one instance and two sharing a database.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { issueServerCode } from "@audit/application/auth/reauth"
import { createDoc } from "@audit/application/docs/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { makeFakeProvider } from "@audit/testkit/fake-provider"
import {
  addPerson,
  PASSWORD,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"
import { type RunningServer, startServer } from "../src/main.ts"
import { CLOSE_ACCESS_CHANGED } from "../src/presentation/realtime/socket-tracker.ts"
import { Browser, coEdit, freePort, subscribe, switchProvider, within } from "./auth-helpers.ts"

const ISSUER = "https://idp.fake.example"
const fake = makeFakeProvider({ id: "fake", redirect: true, revalidateEverySeconds: 60 })
const noMfa = makeFakeProvider({ id: "nomfa", reportsMfa: false })

let db: TestDatabase
let a: RunningServer
let b: RunningServer | undefined
let origin = ""
let owner: Person
let admin: Person
let member: Person
let docId = ""

const start = async () => {
  const port = freePort()
  const url = `http://localhost:${port}`
  const server = await startServer(
    { ...db.config, port, url: new URL(url), trustProxy: true, trustProxyHops: 1 },
    { gracefulStopMs: 500, authProviders: [fake.provider, noMfa.provider] },
  )
  return { server, url }
}

/** A proof printed on the server, for a provider that cannot check anyone again. */
const serverCode = async (person: Person) =>
  (await runAs(db, system)(issueServerCode(person.userId))).code

beforeAll(async () => {
  db = await makeTestDatabase()
  const started = await start()
  a = started.server
  origin = started.url
  owner = await setupWorkspace(db)
  admin = await addPerson(db, owner, "Ada Admin", "admin")
  member = await addPerson(db, owner, "Max Member", "member")
  const doc = await runAs(
    db,
    owner.actor,
  )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Shared" }))
  docId = doc.id
  fake.add({ subject: "fake-owner", email: owner.email, password: "owner at fake" })
  fake.add({ subject: "fake-member", email: member.email, password: "member at fake" })
  fake.add({ subject: "fake-admin", email: admin.email, password: "admin at fake" })
  noMfa.add({ subject: "nomfa-owner", email: owner.email, password: "owner at nomfa" })
}, 60_000)

afterAll(async () => {
  await b?.stop()
  await a?.stop()
  await db?.drop()
})

describe("the sign-in settings", () => {
  test("are the owner's, and every change needs a proof for exactly that", async () => {
    const adminBrowser = new Browser(origin)
    expect((await adminBrowser.signIn(admin.email, PASSWORD)).status).toBe(200)
    expect((await adminBrowser.send("GET", "/api/auth/providers")).status).toBe(403)
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, PASSWORD)
    const save = (headers: Record<string, string>) =>
      ownerBrowser.send(
        "PUT",
        "/api/auth/providers/fake/settings",
        { settings: { issuer: ISSUER } },
        headers,
      )
    expect((await save({})).status).toBe(403)
    expect(
      (await save(await ownerBrowser.proof("roles.manage", { password: PASSWORD }))).status,
    ).toBe(403)
    expect((await save({ "reauth-proof": "guessed" })).status).toBe(403)
    const saved = await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/fake/settings",
      {
        settings: { issuer: ISSUER },
      },
      await ownerBrowser.proof("auth.settings", { password: PASSWORD }),
    )
    expect(saved).toMatchObject({ status: 200, body: { issuer: ISSUER, switchNeeded: true } })
  })

  test("a switch needs a test of exactly that configuration by the owner", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, PASSWORD)
    const confirm = () => ownerBrowser.proof("auth.settings", { password: PASSWORD })
    const overview = await ownerBrowser.json<{ providers: Array<{ id: string; digest: string }> }>(
      "GET",
      "/api/auth/providers",
    )
    const digest = overview.body.providers.find((p) => p.id === "fake")?.digest
    const untested = await ownerBrowser.send(
      "POST",
      "/api/auth/providers/fake/activate",
      { digest },
      await confirm(),
    )
    expect(untested.status).toBe(422)
    const wrong = await ownerBrowser.json("POST", "/api/auth/providers/fake/test", {
      _tag: "Credentials",
      email: owner.email,
      password: "not it",
    })
    expect(wrong.status).toBe(422)
    // Someone else's account at the provider is not a test of the owner.
    const other = await ownerBrowser.json("POST", "/api/auth/providers/fake/test", {
      _tag: "Credentials",
      email: member.email,
      password: "member at fake",
    })
    expect(other.status).toBe(422)
    const asMember = await ownerBrowser.send(
      "POST",
      "/api/auth/providers/fake/activate",
      { digest },
      await confirm(),
    )
    expect(asMember.status).toBe(422)
    expect(await ownerBrowser.me()).toBe(200)
    // A test, then the draft changes: the test no longer stands for it.
    await ownerBrowser.json("POST", "/api/auth/providers/fake/test", {
      _tag: "Credentials",
      email: owner.email,
      password: "owner at fake",
    })
    await ownerBrowser.send(
      "PUT",
      "/api/auth/providers/fake/settings",
      {
        settings: { issuer: `${ISSUER}/other` },
      },
      await confirm(),
    )
    const stale = await ownerBrowser.send(
      "POST",
      "/api/auth/providers/fake/activate",
      { digest },
      await confirm(),
    )
    expect(stale.status).toBe(409)
    await ownerBrowser.send(
      "PUT",
      "/api/auth/providers/fake/settings",
      {
        settings: { issuer: ISSUER },
      },
      await confirm(),
    )
    // A test older than 15 minutes does not count.
    await ownerBrowser.json("POST", "/api/auth/providers/fake/test", {
      _tag: "Credentials",
      email: owner.email,
      password: "owner at fake",
    })
    await db.superuser`update auth_tokens set created_at = now() - interval '16 minutes' where kind = 'test'`
    const old = await ownerBrowser.send(
      "POST",
      "/api/auth/providers/fake/activate",
      { digest },
      await confirm(),
    )
    expect(old.status).toBe(422)
    const [state] = await db.superuser`select provider from auth_state`
    expect(state.provider).toBe("builtin")
  })

  test("a provider that cannot report a second factor waits for the owner's exception", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, PASSWORD)
    await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "everyone"}'::jsonb`
    try {
      // Under the policy the owner's own session needs a second factor first; the session limited
      // to the person's settings still reaches the sign-in settings? No: those are elsewhere.
      await db.superuser`update auth_sessions set mfa_at = now()`
      const result = await switchProvider(ownerBrowser, "nomfa", {
        settings: { issuer: ISSUER },
        test: { _tag: "Credentials", email: owner.email, password: "owner at nomfa" },
        confirm: () => ownerBrowser.proof("auth.settings", { password: PASSWORD }),
      })
      expect(result.tested.status).toBe(200)
      expect(result.activated.status).toBe(422)
      const dry = await ownerBrowser.json<{ blocker: string | null }>(
        "POST",
        "/api/auth/providers/nomfa/dry-run",
      )
      expect(dry.body.blocker).not.toBeNull()
      await ownerBrowser.send(
        "PUT",
        "/api/auth/providers/nomfa/settings",
        {
          settings: { issuer: ISSUER },
          mfaByProvider: true,
        },
        await ownerBrowser.proof("auth.settings", { password: PASSWORD }),
      )
      const excepted = await ownerBrowser.json<{ blocker: string | null }>(
        "POST",
        "/api/auth/providers/nomfa/dry-run",
      )
      expect(excepted.body.blocker).toBeNull()
    } finally {
      await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
    }
  })
})

describe("switching while people work", () => {
  test("ends every session, live update and edit at once, on every instance", async () => {
    const second = await start()
    b = second.server
    const ownerBrowser = new Browser(origin)
    const memberBrowser = new Browser(origin)
    const memberOnB = new Browser(second.url)
    await ownerBrowser.signIn(owner.email, PASSWORD)
    await memberBrowser.signIn(member.email, PASSWORD)
    await memberOnB.signIn(member.email, PASSWORD)
    expect(await memberOnB.me()).toBe(200)
    const liveOnB = await subscribe(memberOnB)
    expect(liveOnB.accepted).toBe(true)
    const editingOnB = coEdit(memberOnB, docId)
    expect(await editingOnB.authenticated).toBe(true)
    const live = await subscribe(memberBrowser)
    expect(live.accepted).toBe(true)
    const editing = coEdit(ownerBrowser, docId)
    expect(await editing.authenticated).toBe(true)

    const switched = await switchProvider(ownerBrowser, "fake", {
      settings: { issuer: ISSUER },
      linkByEmail: true,
      test: { _tag: "Credentials", email: owner.email, password: "owner at fake" },
      confirm: () => ownerBrowser.proof("auth.settings", { password: PASSWORD }),
    })
    expect(switched.tested.status).toBe(200)
    expect(switched.activated.status).toBe(204)

    expect(await within(live.closed, 2_000)).toBe(CLOSE_ACCESS_CHANGED)
    expect(await within(editing.closed, 2_000)).not.toBe("pending")
    editing.destroy()
    expect(await memberBrowser.me()).toBe(401)
    expect(await ownerBrowser.me()).toBe(401)
    // The other instance hears of it at once (instance signals) and reads the epoch from the
    // database: no restart, no wait for the minute's sweep.
    expect(await within(liveOnB.closed, 2_000)).toBe(CLOSE_ACCESS_CHANGED)
    expect(await within(editingOnB.closed, 2_000)).not.toBe("pending")
    editingOnB.destroy()
    expect(await memberOnB.me()).toBe(401)
    // The built-in provider is no longer asked; its pages are gone.
    const builtin = new Browser(origin)
    expect((await builtin.signIn(member.email, PASSWORD)).status).toBe(401)
    expect((await builtin.send("GET", "/api/auth/builtin/get-session")).status).toBe(404)
    expect((await new Browser(origin).json("GET", "/api/auth/provider")).body).toMatchObject({
      provider: "fake",
      status: "ready",
    })
  }, 30_000)

  test("the owner is linked by the switch; others by their verified address, as allowed", async () => {
    const ownerBrowser = new Browser(origin)
    expect((await ownerBrowser.signIn(owner.email, "owner at fake")).body).toMatchObject({
      _tag: "SignedIn",
      userId: owner.userId,
    })
    const memberBrowser = new Browser(origin)
    expect((await memberBrowser.signIn(member.email, "member at fake")).body).toMatchObject({
      userId: member.userId,
    })
    // An admin holds more than the member defaults: never linked by address alone.
    expect((await new Browser(origin).signIn(admin.email, "admin at fake")).status).toBe(401)
  })

  test("reauthentication asks the new provider: the old password proves nothing", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner at fake")
    const old = await ownerBrowser.json("POST", "/api/auth/reauthenticate", {
      action: "auth.settings",
      password: PASSWORD,
    })
    expect(old.status).toBe(422)
    const code = await serverCode(owner)
    expect(await ownerBrowser.proof("auth.settings", { serverCode: code })).toHaveProperty(
      "reauth-proof",
    )
    // A server code works once.
    expect(await ownerBrowser.proof("auth.settings", { serverCode: code })).toEqual({})
  })
})

describe("a provider that is down", () => {
  test("refuses sign-in with 503, never 401, before and during the call", async () => {
    fake.control.down = true
    try {
      expect((await new Browser(origin).signIn(member.email, "member at fake")).status).toBe(503)
    } finally {
      fake.control.down = false
    }
    // Goes down while the sign-in is with it.
    const held = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    fake.control.gate = () => {
      entered.resolve()
      return held.promise
    }
    const pending = new Browser(origin).signIn(member.email, "member at fake")
    await entered.promise
    fake.control.down = true
    held.resolve()
    try {
      expect((await pending).status).toBe(503)
    } finally {
      fake.control.gate = async () => {}
      fake.control.down = false
    }
  })

  test("keeps sessions until revalidate_after, then answers 503 and closes sockets", async () => {
    const memberBrowser = new Browser(origin)
    expect((await memberBrowser.signIn(member.email, "member at fake")).status).toBe(200)
    const live = await subscribe(memberBrowser)
    expect(live.accepted).toBe(true)
    fake.control.down = true
    try {
      expect(await memberBrowser.me()).toBe(200)
      // An access event rechecks every socket; the session still holds.
      const ownerBrowser = new Browser(origin)
      await db.superuser`update auth_sessions set revalidate_after = now() + interval '1 hour' where revoked_at is null`
      fake.control.down = false
      await ownerBrowser.signIn(owner.email, "owner at fake")
      fake.control.down = true
      await ownerBrowser.send("PATCH", "/api/workspace", { name: "Renamed once" })
      expect(await within(live.closed, 500)).toBe("pending")
      await db.superuser`update auth_sessions set revalidate_after = now() - interval '1 minute' where user_id = ${member.userId}`
      expect(await memberBrowser.me()).toBe(503)
      await ownerBrowser.send("PATCH", "/api/workspace", { name: "Renamed twice" })
      expect(await within(live.closed, 2_000)).toBe(CLOSE_ACCESS_CHANGED)
      // Kept, not revoked: once the provider answers, it works again.
      fake.control.down = false
      expect(await memberBrowser.me()).toBe(200)
    } finally {
      fake.control.down = false
    }
  })

  test("a provider that ended its own session ends core's at the next check", async () => {
    const memberBrowser = new Browser(origin)
    await memberBrowser.signIn(member.email, "member at fake")
    for (const ref of fake.control.sessions.keys()) fake.control.sessions.set(ref, "revoked")
    await db.superuser`update auth_sessions set revalidate_after = now() - interval '1 minute' where user_id = ${member.userId}`
    expect(await memberBrowser.me()).toBe(401)
  })
})

describe("an issuer or base URL change", () => {
  test("is a switch, and old links do not carry over", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner at fake")
    const confirm = async () =>
      ownerBrowser.proof("auth.settings", { serverCode: await serverCode(owner) })
    const changed = await switchProvider(ownerBrowser, "fake", {
      settings: { issuer: `${ISSUER}/tenant-2` },
      linkByEmail: false,
      test: { _tag: "Credentials", email: owner.email, password: "owner at fake" },
      confirm,
    })
    expect(changed.saved.body).toMatchObject({ switchNeeded: true })
    expect(changed.activated.status).toBe(204)
    expect(await ownerBrowser.me()).toBe(401)
    // Linked under the old issuer only, and linking by address is off now.
    expect((await new Browser(origin).signIn(member.email, "member at fake")).status).toBe(401)
    expect((await new Browser(origin).signIn(owner.email, "owner at fake")).status).toBe(200)
  })
})

describe("switching back to the built-in provider", () => {
  test("old passwords stay unusable; the owner's test sets theirs", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner at fake")
    const back = await switchProvider(ownerBrowser, "builtin", {
      test: { _tag: "NewPassword", password: "the owner's new password" },
      confirm: async () =>
        ownerBrowser.proof("auth.settings", { serverCode: await serverCode(owner) }),
    })
    expect(back.tested.status).toBe(200)
    expect(back.activated.status).toBe(204)
    expect((await new Browser(origin).signIn(owner.email, PASSWORD)).status).toBe(401)
    expect((await new Browser(origin).signIn(owner.email, "the owner's new password")).status).toBe(
      200,
    )
    expect((await new Browser(origin).signIn(member.email, PASSWORD)).status).toBe(401)
    expect((await new Browser(origin).signIn(member.email, "member at fake")).status).toBe(401)
    const [row] =
      await db.superuser`select count(*)::int as n from account where password is not null`
    expect(row.n).toBe(1)
  })
})
