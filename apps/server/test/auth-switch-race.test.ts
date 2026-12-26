/**
 * A switch on one instance while the old provider is still answering a sign-in, a
 * reauthentication and a redirect on the other: none of them may leave a session or a proof that
 * outlives the switch.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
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
import { type RunningServer, startServer } from "../src/main.ts"
import { Browser, callbackPath, freePort, switchProvider, within } from "./auth-helpers.ts"

const old = makeFakeProvider({ id: "fake", redirect: true, reauthenticate: true })
const next = makeFakeProvider({ id: "next" })
const plain = makeFakeProvider({ id: "plain", reportsMfa: false })

let db: TestDatabase
const servers: Array<RunningServer> = []
const urls: Array<string> = []
let owner: Person
let member: Person

const start = async () => {
  const port = freePort()
  const url = `http://localhost:${port}`
  servers.push(
    await startServer(
      { ...db.config, port, url: new URL(url), trustProxy: true, trustProxyHops: 1 },
      { gracefulStopMs: 500, authProviders: [old.provider, next.provider, plain.provider] },
    ),
  )
  urls.push(url)
  return url
}

beforeAll(async () => {
  db = await makeTestDatabase()
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Max Member", "member")
  old.add({ subject: "old-owner", email: owner.email, password: "owner at old" })
  old.add({ subject: "old-member", email: member.email, password: "member at old" })
  next.add({ subject: "next-owner", email: owner.email, password: "owner at next" })
}, 60_000)

afterAll(async () => {
  for (const server of servers) await server.stop()
  await db?.drop()
})

test("a switch on one instance while the old provider answers on the other leaves nothing of it", async () => {
  const a = await start()
  const b = await start()
  const ownerOnA = new Browser(a)
  await ownerOnA.signIn(owner.email, PASSWORD)
  const toOld = await switchProvider(ownerOnA, "fake", {
    settings: { issuer: "https://old.example" },
    linkByEmail: true,
    test: { _tag: "Credentials", email: owner.email, password: "owner at old" },
    confirm: () => ownerOnA.proof("auth.settings", { password: PASSWORD }),
  })
  expect(toOld.activated.status).toBe(204)
  // The member is linked by a first sign-in under the old provider.
  expect((await new Browser(b).signIn(member.email, "member at old")).status).toBe(200)

  const owner2 = new Browser(a)
  await owner2.signIn(owner.email, "owner at old")
  // Both proofs the switch needs, while the old provider still answers at once.
  const proofs = [
    await owner2.proof("auth.settings", { password: "owner at old" }),
    await owner2.proof("auth.settings", { password: "owner at old" }),
  ]
  const ownerOnB = new Browser(b)
  await ownerOnB.signIn(owner.email, "owner at old")
  const redirecting = new Browser(b)
  const started = await redirecting.json<{ url: string }>("POST", "/api/auth/redirect/start", {
    purpose: "sign_in",
  })
  expect(started.status).toBe(200)
  const query = old.authorize(started.body.url, member.email)!

  // The next three calls to the old provider are held until the switch is done.
  const release = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  let held = 0
  old.control.gate = async () => {
    if (held >= 3) return
    held++
    if (held === 3) arrived.resolve()
    await release.promise
  }
  const signingIn = new Browser(b)
  const inFlight = Promise.all([
    signingIn.json("POST", "/api/auth/sign-in/email", {
      email: member.email,
      password: "member at old",
    }),
    ownerOnB.json<{ proof?: string }>("POST", "/api/auth/reauthenticate", {
      action: "auth.settings",
      password: "owner at old",
    }),
    redirecting.send("GET", `${callbackPath(started.body.url)}?${query.toString()}`),
  ])
  expect(await within(arrived.promise, 5_000)).not.toBe("pending")

  const switched = await switchProvider(owner2, "next", {
    settings: { issuer: "https://next.example" },
    test: { _tag: "Credentials", email: owner.email, password: "owner at next" },
    confirm: async () => proofs.shift()!,
  })
  expect(switched.activated.status).toBe(204)
  release.resolve()
  const [signIn, reauth, callback] = await inFlight
  old.control.gate = async () => {}

  // Each is refused outright, not answered with a session or proof that no longer works.
  expect(signIn.status).not.toBe(200)
  expect(await signingIn.me()).toBe(401)
  expect(reauth.body?.proof).toBeUndefined()
  expect(callback.headers.get("location")).toStartWith("/sign-in?error=")
  expect(await redirecting.me()).toBe(401)
  expect(await ownerOnB.me()).toBe(401)
  const [state] = await db.superuser`select epoch from auth_state`
  const [live] = await db.superuser`
    select count(*)::int as n from auth_sessions
    where provider = 'fake' and revoked_at is null and auth_epoch = ${state.epoch}`
  expect(live.n).toBe(0)
  const [made] = await db.superuser`
    select count(*)::int as n from auth_sessions where provider = 'fake' and created_at > (
      select max(at) from trail_events where action = 'auth.provider_activated')`
  expect(made.n).toBe(0)
  const [proof] = await db.superuser`
    select count(*)::int as n from auth_tokens where kind = 'proof' and auth_epoch = ${state.epoch}`
  expect(proof.n).toBe(0)
}, 30_000)

test("a refused test sign-in counts as a refused confirmation", async () => {
  const ownerBrowser = new Browser(urls[0]!)
  await ownerBrowser.signIn(owner.email, "owner at next")
  const code = (await runAs(db, system)(issueServerCode(owner.userId))).code
  await ownerBrowser.send(
    "PUT",
    "/api/auth/providers/fake/settings",
    { settings: { issuer: "https://old.example" } },
    await ownerBrowser.proof("auth.settings", { serverCode: code }),
  )
  const tested = await ownerBrowser.json("POST", "/api/auth/providers/fake/test", {
    _tag: "Credentials",
    email: owner.email,
    password: "a guess",
  })
  expect(tested.status).toBe(422)
  const [recorded] = await db.superuser`
    select count(*)::int as n from trail_events
    where action = 'auth.reauthentication_failed' and actor_id = ${owner.userId}`
  expect(recorded.n).toBe(1)
})

test("an issuer change while the old issuer answers a redirect gives it no session", async () => {
  const [a, b] = urls as [string, string]
  const serverCode = async () => (await runAs(db, system)(issueServerCode(owner.userId))).code
  const ownerOnA = new Browser(a)
  await ownerOnA.signIn(owner.email, "owner at next")
  const back = await switchProvider(ownerOnA, "fake", {
    settings: { issuer: "https://old.example" },
    linkByEmail: true,
    test: { _tag: "Credentials", email: owner.email, password: "owner at old" },
    confirm: async () => ownerOnA.proof("auth.settings", { serverCode: await serverCode() }),
  })
  expect(back.activated.status).toBe(204)
  const owner2 = new Browser(a)
  await owner2.signIn(owner.email, "owner at old")
  const proofs = [
    await owner2.proof("auth.settings", { password: "owner at old" }),
    await owner2.proof("auth.settings", { password: "owner at old" }),
  ]
  const redirecting = new Browser(b)
  const started = await redirecting.json<{ url: string }>("POST", "/api/auth/redirect/start", {
    purpose: "sign_in",
  })
  const query = old.authorize(started.body.url, owner.email)!

  const release = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  let held = 0
  old.control.gate = async () => {
    if (held >= 1) return
    held++
    arrived.resolve()
    await release.promise
  }
  const callback = redirecting.send("GET", `${callbackPath(started.body.url)}?${query.toString()}`)
  expect(await within(arrived.promise, 5_000)).not.toBe("pending")
  const changed = await switchProvider(owner2, "fake", {
    settings: { issuer: "https://changed.example" },
    test: { _tag: "Credentials", email: owner.email, password: "owner at old" },
    confirm: async () => proofs.shift()!,
  })
  expect(changed.activated.status).toBe(204)
  release.resolve()
  expect((await callback).headers.get("location")).toStartWith("/sign-in?error=")
  old.control.gate = async () => {}
  expect(await redirecting.me()).toBe(401)
  const [live] = await db.superuser`
    select count(*)::int as n from auth_sessions s join auth_state st on true
    where s.revoked_at is null and s.auth_epoch = st.epoch and s.issuer = 'https://old.example'`
  expect(live.n).toBe(0)
}, 30_000)

test("nobody turns on a second-factor policy the active provider cannot report on", async () => {
  plain.add({ subject: "plain-owner", email: owner.email, password: "owner at plain" })
  await db.superuser`update auth_state set provider = 'plain', issuer = 'https://plain.example', settings = '{"issuer":"https://plain.example"}', digest = 'plain-test'`
  await db.superuser`insert into identity_links (provider, issuer, subject, user_id, linked_by, confirmed_by) values ('plain', 'https://plain.example', 'plain-owner', ${owner.userId}, 'admin', 'owner')`
  const ownerBrowser = new Browser(urls[0]!)
  expect((await ownerBrowser.signIn(owner.email, "owner at plain")).status).toBe(200)
  const settings = (
    await ownerBrowser.json<{ settings: Record<string, unknown> }>("GET", "/api/workspace")
  ).body.settings
  const require = () =>
    ownerBrowser.send("PATCH", "/api/workspace", {
      settings: { ...settings, twoFactorPolicy: "everyone" },
    })
  expect((await require()).status).toBe(422)
  const [kept] = await db.superuser`select settings->>'twoFactorPolicy' as policy from workspace`
  expect(kept.policy).toBe("off")
  // Once the owner records that the provider enforces one itself, it may.
  await db.superuser`insert into auth_provider_settings (provider, mfa_by_provider) values ('plain', true)`
  expect((await require()).status).toBe(200)
  await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
})
