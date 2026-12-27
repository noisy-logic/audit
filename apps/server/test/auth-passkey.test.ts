/**
 * Passkeys of the built-in provider, through the real server, with a software authenticator
 * (`@audit/testkit/webauthn`): registering, signing in with and without user verification, and the
 * answers that must be refused.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { issueServerCode } from "@audit/application/auth/reauth"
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
import { type CeremonyOptions, SoftPasskey } from "@audit/testkit/webauthn"
import { type RunningServer, startServer } from "../src/main.ts"
import { Browser, freePort, switchProvider } from "./auth-helpers.ts"

const ISSUER = "https://idp.fake.example"
const fake = makeFakeProvider({ id: "fake" })

let db: TestDatabase
let server: RunningServer
let origin = ""
let owner: Person

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  server = await startServer(
    { ...db.config, port, url: new URL(origin), trustProxy: true, trustProxyHops: 1 },
    { gracefulStopMs: 500, authProviders: [fake.provider] },
  )
  owner = await setupWorkspace(db)
}, 60_000)

afterAll(async () => {
  await server?.stop()
  await db?.drop()
})

type Options = { challenge: string; rp: { id?: string }; rpId?: string }

/** Signs `person` in with their password and registers a new passkey on their own page. */
const enroll = async (person: Person) => {
  const browser = new Browser(origin)
  expect((await browser.signIn(person.email, PASSWORD)).status).toBe(200)
  const key = await SoftPasskey.create()
  const options = await browser.json<Options>(
    "GET",
    "/api/auth/builtin/passkey/generate-register-options",
  )
  expect(options.status).toBe(200)
  const registered = await browser.send("POST", "/api/auth/builtin/passkey/verify-registration", {
    response: await key.register(options.body, { origin }),
    name: "Laptop",
  })
  expect(registered.status).toBe(200)
  return key
}

/** The sign-in page's passkey button, in a fresh browser unless one is given. */
const challenge = async (browser = new Browser(origin)) => {
  const options = await browser.json<Options>("POST", "/api/auth/sign-in/passkey/options")
  expect(options.status).toBe(200)
  return { browser, options: options.body }
}

const signIn = async (key: SoftPasskey, ceremony: Partial<CeremonyOptions> = {}) => {
  const { browser, options } = await challenge()
  const response = await key.assert(options, { origin, ...ceremony })
  const answer = await browser.json("POST", "/api/auth/sign-in/passkey", { response })
  return { ...answer, browser, response }
}

const coreSessions = async (userId: string) =>
  (
    await db.superuser`select count(*)::int as n from auth_sessions where user_id = ${userId} and revoked_at is null`
  )[0].n as number

const providerSessions = async (userId: string) =>
  (await db.superuser`select count(*)::int as n from session where user_id = ${userId}`)[0]
    .n as number

describe("passkeys", () => {
  test("register, then sign in; only a user-verifying one counts as a second factor", async () => {
    const person = await addPerson(db, owner, "Pia Passkey", "member")
    const key = await enroll(person)
    const [row] =
      await db.superuser`select credential_id from passkey where user_id = ${person.userId}`
    expect(row.credential_id).toBe(key.id)

    await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "everyone"}'::jsonb`
    try {
      const verified = await signIn(key)
      expect(verified.status).toBe(200)
      expect(verified.body).toMatchObject({
        _tag: "SignedIn",
        userId: person.userId,
        twoFactorRequired: false,
      })
      expect((await verified.browser.json("GET", "/api/me")).body).toMatchObject({
        twoFactorRequired: false,
      })

      const presence = await signIn(key, { userVerified: false })
      expect(presence.status).toBe(200)
      expect(presence.body).toMatchObject({ _tag: "SignedIn", twoFactorRequired: true })
      expect((await presence.browser.json("GET", "/api/me")).body).toMatchObject({
        twoFactorRequired: true,
      })
      const recorded = await db.superuser`
        select meta->'details'->>'secondFactor' as second from trail_events
        where action = 'auth.signed_in' and entity_id = ${person.userId} order by seq`
      expect(recorded.map((entry: { second: string }) => entry.second)).toEqual([
        "false",
        "true",
        "false",
      ])
    } finally {
      await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
    }
  })

  test("an answer made for another origin is refused", async () => {
    const person = await addPerson(db, owner, "Olga Origin", "member")
    const key = await enroll(person)
    const before = await coreSessions(person.userId)
    for (const elsewhere of ["https://evil.example", origin.replace("localhost", "127.0.0.1")]) {
      expect((await signIn(key, { origin: elsewhere })).status).toBe(401)
    }
    expect(await coreSessions(person.userId)).toBe(before)
    // Registration checks the origin the same way (from a session that verified the person).
    const { browser } = await signIn(key)
    const options = await browser.json<Options>(
      "GET",
      "/api/auth/builtin/passkey/generate-register-options",
    )
    const stranger = await SoftPasskey.create()
    const refused = await browser.send("POST", "/api/auth/builtin/passkey/verify-registration", {
      response: await stranger.register(options.body, { origin: "https://evil.example" }),
    })
    expect(refused.status).toBe(400)
    expect(
      (
        await db.superuser`select count(*)::int as n from passkey where user_id = ${person.userId}`
      )[0].n,
    ).toBe(1)
  })

  test("a session without a second factor cannot add one when the person has one", async () => {
    const person = await addPerson(db, owner, "Nia Nonverified", "member")
    const key = await enroll(person)
    const addFrom = async (browser: Browser) =>
      (await browser.send("GET", "/api/auth/builtin/passkey/generate-register-options")).status
    const presence = await signIn(key, { userVerified: false })
    expect(presence.status).toBe(200)
    expect(await addFrom(presence.browser)).toBe(403)
    const password = new Browser(origin)
    await password.signIn(person.email, PASSWORD)
    expect(await addFrom(password)).toBe(403)
    const verified = await signIn(key)
    expect(await addFrom(verified.browser)).toBe(200)
  })

  test("a challenge signs in once", async () => {
    const person = await addPerson(db, owner, "Ray Replay", "member")
    const key = await enroll(person)
    const first = await signIn(key)
    expect(first.status).toBe(200)
    const before = await coreSessions(person.userId)
    // The same answer again, in the same browser: its challenge is used up.
    const again = await first.browser.json("POST", "/api/auth/sign-in/passkey", {
      response: first.response,
    })
    expect(again.status).toBe(401)
    // And for a fresh challenge it signs the wrong one.
    const fresh = await challenge()
    const replayed = await fresh.browser.json("POST", "/api/auth/sign-in/passkey", {
      response: first.response,
    })
    expect(replayed.status).toBe(401)
    // An answer with no challenge cookie at all.
    const bare = new Browser(origin)
    expect(
      (await bare.json("POST", "/api/auth/sign-in/passkey", { response: first.response })).status,
    ).toBe(401)
    expect(await coreSessions(person.userId)).toBe(before)
  })

  test("a signature counter that goes back is refused", async () => {
    const person = await addPerson(db, owner, "Cora Counter", "member")
    const key = await enroll(person)
    expect((await signIn(key, { counter: 10 })).status).toBe(200)
    const before = await coreSessions(person.userId)
    // A cloned authenticator: behind, or standing still.
    expect((await signIn(key, { counter: 9 })).status).toBe(401)
    expect((await signIn(key, { counter: 10 })).status).toBe(401)
    expect(await coreSessions(person.userId)).toBe(before)
    expect((await signIn(key, { counter: 11 })).status).toBe(200)
  })

  test("a deactivated person's passkey signs nobody in, and leaves no session behind", async () => {
    const person = await addPerson(db, owner, "Dina Departed", "member")
    const key = await enroll(person)
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, PASSWORD)
    expect(
      (await ownerBrowser.send("POST", `/api/members/${person.userId}/deactivate`)).status,
    ).toBe(204)
    const refused = await signIn(key)
    expect(refused.status).toBe(401)
    expect(refused.browser.cookies.has("audit_session")).toBe(false)
    expect(await coreSessions(person.userId)).toBe(0)
    // Better Auth made its own session before core refused; core ends it.
    expect(await providerSessions(person.userId)).toBe(0)
    expect(
      (
        await db.superuser`select count(*)::int as n from trail_events where action = 'auth.sign_in_failed' and meta->'details'->>'reason' = 'deactivated' and meta->'details'->>'subject' = ${person.userId}`
      )[0].n,
    ).toBe(1)
  })

  test("a built-in passkey proves nothing under another provider, nor after switching back", async () => {
    const person = await addPerson(db, owner, "Paul Provider", "member")
    const key = await enroll(person)
    // A challenge fetched while the built-in provider was still active.
    const pending = await challenge()
    fake.add({ subject: "s-owner", email: owner.email, password: "owner at fake" })
    const serverCode = async () => (await runAs(db, system)(issueServerCode(owner.userId))).code
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, PASSWORD)
    const away = await switchProvider(ownerBrowser, "fake", {
      settings: { issuer: ISSUER },
      test: { _tag: "Credentials", email: owner.email, password: "owner at fake" },
      confirm: () => ownerBrowser.proof("auth.settings", { password: PASSWORD }),
    })
    expect(away.activated.status).toBe(204)

    const late = await pending.browser.json("POST", "/api/auth/sign-in/passkey", {
      response: await key.assert(pending.options, { origin }),
    })
    expect(late.status).toBe(422)
    expect(
      (await new Browser(origin).send("POST", "/api/auth/sign-in/passkey/options")).status,
    ).toBe(422)
    expect(
      (
        await new Browser(origin).send("POST", "/api/auth/builtin/passkey/verify-authentication", {
          response: await key.assert(pending.options, { origin }),
        })
      ).status,
    ).toBe(404)
    expect(await coreSessions(person.userId)).toBe(0)

    const ownerAtFake = new Browser(origin)
    await ownerAtFake.signIn(owner.email, "owner at fake")
    const back = await switchProvider(ownerAtFake, "builtin", {
      test: { _tag: "NewPassword", password: "the owner's new password" },
      confirm: async () => ownerAtFake.proof("auth.settings", { serverCode: await serverCode() }),
    })
    expect(back.activated.status).toBe(204)
    expect((await signIn(key)).status).toBe(401)
    expect(await coreSessions(person.userId)).toBe(0)
  })
})
