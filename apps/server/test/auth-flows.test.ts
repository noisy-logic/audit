/**
 * Proofs, redirect sign-in, recovery, the built-in second factor, cookie shadowing and revocation,
 * through the real server.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { issueRecoveryLink } from "@audit/application/auth/account"
import { redirectCallbackPath } from "@audit/application/auth/provider"
import { configDigest } from "@audit/application/auth/state"
import { addOwner, resetPassword } from "@audit/application/admin/operator"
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
import { CurrentActor } from "@audit/domain/actor"
import { Effect } from "effect"
import { type RunningServer, startServer } from "../src/main.ts"
import { Browser, coEdit, freePort, subscribe, within } from "./auth-helpers.ts"

const ISSUER = "https://idp.fake.example"
const fake = makeFakeProvider({ id: "fake", redirect: true })

let db: TestDatabase
let server: RunningServer
let recovery: RunningServer
let origin = ""
let recoveryOrigin = ""
let owner: Person
let member: Person
let docId = ""

const start = async (authRecovery: boolean) => {
  const port = freePort()
  const url = `http://localhost:${port}`
  const running = await startServer(
    { ...db.config, port, url: new URL(url), trustProxy: true, trustProxyHops: 1, authRecovery },
    { gracefulStopMs: 500, authProviders: [fake.provider] },
  )
  return { running, url }
}

beforeAll(async () => {
  db = await makeTestDatabase()
  const main = await start(false)
  server = main.running
  origin = main.url
  const rescue = await start(true)
  recovery = rescue.running
  recoveryOrigin = rescue.url
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Max Member", "member")
  const doc = await runAs(
    db,
    owner.actor,
  )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Shared" }))
  docId = doc.id
}, 60_000)

afterAll(async () => {
  await recovery?.stop()
  await server?.stop()
  await db?.drop()
})

const signedIn = async (person: Person, at = origin) => {
  const browser = new Browser(at)
  expect((await browser.signIn(person.email, PASSWORD)).status).toBe(200)
  return browser
}

const createRole = (browser: Browser, name: string, headers: Record<string, string>) =>
  browser.send("POST", "/api/roles", { name, permissions: ["trail.read"] }, headers)

describe("proofs", () => {
  test("are single use under concurrency, for one action, one session, five minutes", async () => {
    const ownerBrowser = await signedIn(owner)
    const proof = await ownerBrowser.proof("roles.manage", { password: PASSWORD })
    const raced = await Promise.all([
      createRole(ownerBrowser, "Race one", proof),
      createRole(ownerBrowser, "Race two", proof),
    ])
    expect(raced.map((response) => response.status).toSorted()).toEqual([200, 403])
    const wrongAction = await ownerBrowser.proof("components.manage", { password: PASSWORD })
    expect((await createRole(ownerBrowser, "Wrong action", wrongAction)).status).toBe(403)
    const otherSession = await signedIn(owner)
    const theirs = await otherSession.proof("roles.manage", { password: PASSWORD })
    expect((await createRole(ownerBrowser, "Other session", theirs)).status).toBe(403)
    const expired = await ownerBrowser.proof("roles.manage", { password: PASSWORD })
    await db.superuser`update auth_tokens set expires_at = now() - interval '1 second' where kind = 'proof'`
    expect((await createRole(ownerBrowser, "Expired", expired)).status).toBe(403)
    const oldEpoch = await ownerBrowser.proof("roles.manage", { password: PASSWORD })
    await db.superuser`update auth_tokens set auth_epoch = auth_epoch - 1 where kind = 'proof' and used_at is null`
    expect((await createRole(ownerBrowser, "Old epoch", oldEpoch)).status).toBe(403)
  })
})

describe("an older instance on the same database", () => {
  test("accounts it created get their built-in link at start; unlinked ones do not", async () => {
    // As an older build accepts an invite: account and password, no identity link.
    const fromOld = await addPerson(db, owner, "Olaf Older", "member")
    await db.superuser`delete from identity_links where user_id = ${fromOld.userId}`
    expect((await new Browser(origin).signIn(fromOld.email, PASSWORD)).status).toBe(401)
    // Someone an admin unlinked from the built-in provider on purpose, once they had another.
    const unlinked = await addPerson(db, owner, "Una Unlinked", "member")
    const ownerBrowser = await signedIn(owner)
    const [builtinLink] =
      await db.superuser`select id from identity_links where user_id = ${unlinked.userId}`
    expect(
      (
        await ownerBrowser.send(
          "POST",
          `/api/members/${unlinked.userId}/identities`,
          { provider: "fake", issuer: ISSUER, subject: "s-una" },
          await ownerBrowser.proof("identity.link", { password: PASSWORD }),
        )
      ).status,
    ).toBe(204)
    expect(
      (
        await ownerBrowser.send(
          "DELETE",
          `/api/members/${unlinked.userId}/identities/${builtinLink.id}`,
        )
      ).status,
    ).toBe(204)

    const restarted = await start(false)
    try {
      const at = (email: string) => new Browser(restarted.url).signIn(email, PASSWORD)
      expect((await at(fromOld.email)).status).toBe(200)
      expect((await at(unlinked.email)).status).toBe(401)
    } finally {
      await restarted.running.stop()
    }
  })
})

describe("addresses", () => {
  test("one IPv6 /64 counts as one address for the lockout", async () => {
    const person = await addPerson(db, owner, "Ivy Six", "member")
    const from = (address: string, password: string) =>
      fetch(`${origin}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, "x-forwarded-for": address },
        body: JSON.stringify({ email: person.email, password }),
      }).then((response) => response.status)
    for (let host = 1; host <= 6; host++) {
      expect(await from(`2001:db8:aa:1::${host}`, "not the password")).toBe(401)
    }
    expect(await from("2001:db8:aa:1:ffff::99", PASSWORD)).toBe(429)
    // Another /64 is another address.
    expect(await from("2001:db8:aa:2::1", PASSWORD)).toBe(200)
  })
})

describe("guessing the password from a signed-in session", () => {
  test("the security pages count wrong passwords with reauthentication, and record them", async () => {
    const person = await addPerson(db, owner, "Gus Guess", "member")
    const browser = await signedIn(person)
    const change = (currentPassword: string) =>
      browser.send("POST", "/api/auth/builtin/change-password", {
        currentPassword,
        newPassword: "a brand new passphrase",
      })
    // Three on the page (Better Auth's own limit allows three in ten seconds), seven for proofs.
    for (let guess = 0; guess < 3; guess++) {
      expect((await change(`wrong guess ${guess}`)).status).toBe(400)
    }
    for (let guess = 3; guess < 10; guess++) {
      expect(await browser.proof("roles.manage", { password: `wrong guess ${guess}` })).toEqual({})
    }
    const [recorded] = await db.superuser`
      select count(*)::int as n from trail_events
      where action = 'auth.reauthentication_failed' and actor_id = ${person.userId}`
    expect(recorded.n).toBe(10)
    // Nothing is checked any more, the right password included, here or for a proof.
    expect((await change(PASSWORD)).status).toBe(429)
    expect(await browser.proof("roles.manage", { password: PASSWORD })).toEqual({})
  })
})

describe("a code from the authenticator app", () => {
  test("confirms only for someone without a password", async () => {
    const person = await addPerson(db, owner, "Cody Code", "member")
    const browser = await signedIn(person)
    const enabled = await browser.json<{ totpURI: string }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    const verified = await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", {
      code: totp(secret),
    })
    expect(verified.status).toBe(200)
    const confirm = (code: string) =>
      browser.json<{ proof?: string; field?: string }>("POST", "/api/auth/reauthenticate", {
        action: "roles.manage",
        code,
      })

    // With a password, a right code would trade it for a six-digit search.
    const refused = await confirm(totp(secret))
    expect(refused.status).toBe(422)
    expect(refused.body.proof).toBeUndefined()

    await db.superuser`update account set password = null where user_id = ${person.userId}`
    const right = totp(secret)
    const wrong = right === "000000" ? "000001" : "000000"
    expect((await confirm(wrong)).body.proof).toBeUndefined()
    expect((await confirm(right)).body.proof).toBeString()
  })
})

describe("the audit log", () => {
  test("records a password reset and a sign-out once each, for the person", async () => {
    const person = await addPerson(db, owner, "Rita Record", "member")
    const recorded = async (action: string) =>
      (
        await db.superuser`
          select count(*)::int as n from trail_events
          where action = ${action} and entity_id = ${person.userId}`
      )[0].n
    const link = await runAs(db, system)(resetPassword(person.email))
    const token = new URL(link!.url).searchParams.get("token")!
    const reset = () =>
      new Browser(origin).send("POST", "/api/auth/password-reset", {
        token,
        password: "a fresh long passphrase",
      })
    expect((await reset()).status).toBe(204)
    // The link works once, so a second use records nothing.
    expect((await reset()).status).toBe(422)
    expect(await recorded("auth.password_reset")).toBe(1)

    const browser = new Browser(origin)
    expect((await browser.signIn(person.email, "a fresh long passphrase")).status).toBe(200)
    expect((await browser.send("POST", "/api/auth/sign-out")).ok).toBe(true)
    expect(await recorded("auth.signed_out")).toBe(1)
  })
})

describe("a member's sign-ins", () => {
  type Link = { id: string; provider: string }
  const linksOf = async (browser: Browser, userId: string) =>
    (await browser.json<Array<Link>>("GET", `/api/members/${userId}/identities`)).body

  test("the last one cannot be removed, by an admin or by the person", async () => {
    const person = await addPerson(db, owner, "Lena Last", "member")
    const ownerBrowser = await signedIn(owner)
    const [only] = await linksOf(ownerBrowser, person.userId)
    const refused = await ownerBrowser.json<{ message: string }>(
      "DELETE",
      `/api/members/${person.userId}/identities/${only!.id}`,
    )
    expect(refused.status).toBe(409)
    expect(refused.body.message).toContain("Deactivate the member instead")

    const personBrowser = await signedIn(person)
    expect((await personBrowser.send("DELETE", `/api/auth/identities/${only!.id}`)).status).toBe(
      409,
    )
    expect(await personBrowser.me()).toBe(200)
    expect((await linksOf(ownerBrowser, person.userId)).map((link) => link.provider)).toEqual([
      "builtin",
    ])
  })

  test("a reset link gives back the password sign-in an admin removed", async () => {
    const person = await addPerson(db, owner, "Rob Removed", "member")
    const ownerBrowser = await signedIn(owner)
    const linked = await ownerBrowser.send(
      "POST",
      `/api/members/${person.userId}/identities`,
      { provider: "fake", issuer: ISSUER, subject: "s-rob" },
      await ownerBrowser.proof("identity.link", { password: PASSWORD }),
    )
    expect(linked.status).toBe(204)
    const builtin = (await linksOf(ownerBrowser, person.userId)).find(
      (link) => link.provider === "builtin",
    )!
    expect(
      (await ownerBrowser.send("DELETE", `/api/members/${person.userId}/identities/${builtin.id}`))
        .status,
    ).toBe(204)
    expect((await new Browser(origin).signIn(person.email, PASSWORD)).status).toBe(401)

    const created = await ownerBrowser.json<{ url: string }>(
      "POST",
      `/api/members/${person.userId}/password-reset-link`,
    )
    expect(created.status).toBe(200)
    const token = new URL(created.body.url).searchParams.get("token")!
    expect(
      (
        await new Browser(origin).send("POST", "/api/auth/password-reset", {
          token,
          password: "a password set again",
        })
      ).status,
    ).toBe(204)
    expect(
      (await new Browser(origin).signIn(person.email, "a password set again")).status,
    ).toBe(200)
    const [restored] =
      await db.superuser`select linked_by from identity_links where user_id = ${person.userId} and provider = 'builtin'`
    expect(restored.linked_by).toBe("reset")
  })
})

describe("handing out the largest grants", () => {
  test("a role change and an ownership transfer need a fresh proof", async () => {
    const ownerBrowser = await signedIn(owner)
    const person = await addPerson(db, owner, "Rob Role", "member")
    const promote = (headers: Record<string, string> = {}) =>
      ownerBrowser.send(
        "POST",
        "/api/members/role",
        { userId: person.userId, role: "admin" },
        headers,
      )
    expect((await promote()).status).toBe(403)
    expect(
      (await ownerBrowser.send("POST", `/api/members/${person.userId}/transfer-ownership`)).status,
    ).toBe(403)
    const [still] =
      await db.superuser`select role from workspace_members where user_id = ${person.userId}`
    expect(still.role).toBe("member")
    expect(
      (await promote(await ownerBrowser.proof("roles.manage", { password: PASSWORD }))).status,
    ).toBe(204)
  })
})

describe("redirect sign-in", () => {
  beforeAll(async () => {
    await db.superuser`update auth_state set provider = 'fake', issuer = ${ISSUER}, settings = ${{ issuer: ISSUER }}, digest = 'redirect-test'`
    await db.superuser`insert into identity_links (provider, issuer, subject, user_id, linked_by, confirmed_by) values ('fake', ${ISSUER}, 's-owner', ${owner.userId}, 'admin', 'owner')`
    fake.add({ subject: "s-owner", email: owner.email, password: "owner" })
  })
  afterAll(async () => {
    await db.superuser`update auth_state set provider = 'builtin', issuer = 'audit', settings = '{}', digest = ''`
  })

  const startFlow = async (
    browser: Browser,
    body: Record<string, unknown> = { purpose: "sign_in" },
  ) => browser.json<{ url: string }>("POST", "/api/auth/redirect/start", body)

  const callback = (browser: Browser, query: URLSearchParams) =>
    browser.send("GET", `${redirectCallbackPath("fake", ISSUER)}?${query.toString()}`)

  test("signs in once; a replayed or foreign state is refused", async () => {
    const browser = new Browser(origin)
    const started = await startFlow(browser, { purpose: "sign_in", returnTo: "/projects?tab=1" })
    expect(started.status).toBe(200)
    const query = fake.authorize(started.body.url, owner.email)!
    const done = await callback(browser, query)
    expect(done.status).toBe(302)
    expect(done.headers.get("location")).toBe("/projects?tab=1")
    expect(done.headers.get("cache-control")).toBe("no-store")
    expect(done.headers.get("referrer-policy")).toBe("no-referrer")
    expect(await browser.me()).toBe(200)
    const replay = await callback(browser, query)
    expect(replay.headers.get("location")).toBe("/sign-in?error=expired")

    // State from this browser, completed in another one.
    const victim = new Browser(origin)
    const theirs = await startFlow(victim)
    const thief = new Browser(origin)
    const stolen = await callback(thief, fake.authorize(theirs.body.url, owner.email)!)
    expect(stolen.headers.get("location")).toBe("/sign-in?error=browser")
    expect(await thief.me()).toBe(401)
    // Without the pre-login cookie at all.
    const bare = new Browser(origin)
    const own = await startFlow(bare)
    bare.cookies.clear()
    expect(
      (await callback(bare, fake.authorize(own.body.url, owner.email)!)).headers.get("location"),
    ).toBe("/sign-in?error=browser")
  })

  test("the provider's error, an old epoch and another purpose are refused", async () => {
    const browser = new Browser(origin)
    fake.control.redirectError = "access_denied"
    const denied = await startFlow(browser)
    expect(
      (await callback(browser, fake.authorize(denied.body.url, owner.email)!)).headers.get(
        "location",
      ),
    ).toBe("/sign-in?error=refused")
    fake.control.redirectError = null
    const before = await startFlow(browser)
    await db.superuser`update auth_state set epoch = epoch + 1`
    expect(
      (await callback(browser, fake.authorize(before.body.url, owner.email)!)).headers.get(
        "location",
      ),
    ).toBe("/sign-in?error=expired")
    // A reauthentication started in one session cannot finish in another, nor signed out.
    const ownerBrowser = new Browser(origin)
    const first = await startFlow(ownerBrowser)
    await callback(ownerBrowser, fake.authorize(first.body.url, owner.email)!)
    const reauth = await startFlow(ownerBrowser, {
      purpose: "reauthenticate",
      action: "auth.settings",
      returnTo: "/x",
    })
    expect(reauth.status).toBe(200)
    const query = fake.authorize(reauth.body.url, owner.email)!
    expect(new URL(reauth.body.url).searchParams.get("prompt")).toBe("login")
    const signedOut = new Browser(origin)
    signedOut.cookies.set("audit_flow", ownerBrowser.cookies.get("audit_flow")!)
    expect((await callback(signedOut, query)).headers.get("location")).toBe("/x#error=session")
    const fresh = await startFlow(ownerBrowser, {
      purpose: "reauthenticate",
      action: "auth.settings",
      returnTo: "/x",
    })
    const proved = await callback(ownerBrowser, fake.authorize(fresh.body.url, owner.email)!)
    expect(proved.headers.get("location")).toMatch(/^\/x#reauth=[\w-]+$/)
  })

  test("returnTo only ever names a path in the app", async () => {
    const browser = new Browser(origin)
    for (const returnTo of [
      "//evil.example",
      "/\\evil.example",
      "\\\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "/ /evil",
      "evil.example",
    ]) {
      expect((await startFlow(browser, { purpose: "sign_in", returnTo })).status).toBe(400)
    }
    // Percent-encoded slashes stay a path here: the browser never reads them as a host.
    const encoded = await startFlow(browser, {
      purpose: "sign_in",
      returnTo: "/%2F%2Fevil.example",
    })
    const done = await callback(browser, fake.authorize(encoded.body.url, owner.email)!)
    expect(done.headers.get("location")).toBe("/%2F%2Fevil.example")
  })

  test("starting flows is limited per address like signing in", async () => {
    const browser = new Browser(origin)
    const statuses: Array<number> = []
    // The test server allows 30 sign-ins per address and minute.
    for (let start = 0; start < 31; start++) statuses.push((await startFlow(browser)).status)
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true)
    expect(statuses[30]).toBe(429)
  })
})

describe("recovery", () => {
  const recoveryLink = async (person: Person) =>
    new URL((await runAs(db, system)(issueRecoveryLink(person.userId))).url).pathname

  test("only a fresh, unused link of the owner signs in, into the auth settings alone", async () => {
    const memberAtWork = await signedIn(member)
    const rescued = new Browser(recoveryOrigin)
    expect((await rescued.signIn(owner.email, PASSWORD)).status).toBe(503)
    expect((await rescued.json("GET", "/api/auth/provider")).body).toMatchObject({
      status: "recovery",
    })
    // Other sessions are refused in recovery mode, and kept for when it ends.
    const memberOnRecovery = new Browser(recoveryOrigin)
    memberOnRecovery.cookies.set("audit_session", memberAtWork.cookies.get("audit_session")!)
    Object.assign(memberOnRecovery, { ip: memberAtWork.ip })
    expect(await memberOnRecovery.me()).toBe(503)

    const link = await recoveryLink(owner)
    // A link preview or scanner fetching it uses nothing up.
    const preview = await new Browser(recoveryOrigin).send("GET", link)
    expect(preview.status).toBe(200)
    expect(preview.headers.get("set-cookie")).toBeNull()
    expect((await fetch(`${recoveryOrigin}${link}`, { method: "HEAD" })).status).toBe(200)
    const opened = await rescued.send("POST", link)
    expect(opened.status).toBe(302)
    expect((await new Browser(recoveryOrigin).send("POST", link)).headers.get("location")).toBe(
      "/sign-in?error=recovery",
    )
    expect((await rescued.send("GET", "/api/auth/providers")).status).toBe(200)
    for (const path of ["/api/projects", "/api/members", "/api/roles", `/files/${docId}`]) {
      expect((await rescued.send("GET", path)).status).toBe(401)
    }
    expect((await subscribe(rescued)).accepted).toBe(false)
    expect(await rescued.proof("auth.settings")).toHaveProperty("reauth-proof")
    expect(await rescued.proof("roles.manage")).toEqual({})

    const expired = await recoveryLink(owner)
    await db.superuser`update auth_tokens set expires_at = now() - interval '1 second' where kind = 'recovery' and used_at is null`
    expect((await new Browser(recoveryOrigin).send("POST", expired)).headers.get("location")).toBe(
      "/sign-in?error=recovery",
    )
    const notOwner = await recoveryLink(member)
    expect((await new Browser(recoveryOrigin).send("POST", notOwner)).headers.get("location")).toBe(
      "/sign-in?error=recovery",
    )
    // Leaving recovery mode: the member's session works again on a normal instance.
    expect(await memberAtWork.me()).toBe(200)
  })

  test("create-owner and reset-password under another provider", async () => {
    await db.superuser`update auth_state set provider = 'fake', issuer = ${ISSUER}`
    try {
      const reset = await db.runtime.runPromise(
        resetPassword(owner.email).pipe(Effect.provideService(CurrentActor, system), Effect.flip),
      )
      expect(reset).toMatchObject({ _tag: "ValidationError" })
      const created = await runAs(
        db,
        system,
      )(addOwner({ email: "second.owner@example.test", name: "Second", workspaceName: "W" }))
      expect(created).toMatchObject({ status: "created", link: "recovery" })
      const [credentials] = await db.superuser`
        select count(*)::int as n from account a join "user" u on u.id = a.user_id
        where u.email = 'second.owner@example.test'`
      expect(credentials.n).toBe(0)
    } finally {
      await db.superuser`update auth_state set provider = 'builtin', issuer = 'audit'`
    }
  })

  test("an owner with no link at the active provider links their own from recovery", async () => {
    const [second] =
      await db.superuser`select id from "user" where email = 'second.owner@example.test'`
    const digest = configDigest("fake", ISSUER, { issuer: ISSUER })
    await db.superuser`update auth_state set provider = 'fake', issuer = ${ISSUER}, settings = ${{ issuer: ISSUER }}, digest = ${digest}`
    await db.superuser`insert into auth_provider_settings (provider, settings) values ('fake', ${{ issuer: ISSUER }}) on conflict (provider) do update set settings = excluded.settings`
    fake.add({ subject: "s-second", email: "second.owner@example.test", password: "second" })
    try {
      // Nobody can link the owner, and the owner cannot sign in to do it.
      expect((await new Browser(origin).signIn("second.owner@example.test", "second")).status).toBe(
        401,
      )
      const rescued = new Browser(recoveryOrigin)
      await rescued.send("POST", await recoveryLink({ userId: second.id } as Person))
      const tested = await rescued.json("POST", "/api/auth/providers/fake/test", {
        _tag: "Credentials",
        email: "second.owner@example.test",
        password: "second",
      })
      expect(tested.status).toBe(200)
      const linkOwner = (headers: Record<string, string>) =>
        rescued.send("POST", "/api/auth/providers/fake/link-owner", undefined, headers)
      expect((await linkOwner({})).status).toBe(403)
      expect((await linkOwner(await rescued.proof("auth.settings"))).status).toBe(204)
      expect(
        (await new Browser(origin).signIn("second.owner@example.test", "second")).body,
      ).toMatchObject({ _tag: "SignedIn", userId: second.id })
    } finally {
      await db.superuser`update auth_state set provider = 'builtin', issuer = 'audit', settings = '{}', digest = ''`
    }
  })
})

const base32 = (text: string) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  let bits = ""
  for (const char of text.replaceAll("=", "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0")
  }
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)))
}

const totp = (secret: string) => {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const digest = createHmac("sha1", base32(secret)).update(counter).digest()
  const offset = digest[digest.length - 1]! & 0xf
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}

describe("the built-in second factor", () => {
  test("enrolling counts for the session; a later sign-in asks for it and records it once", async () => {
    const person = await addPerson(db, owner, "Tom Totp", "member")
    const browser = await signedIn(person)
    const enabled = await browser.json<{ totpURI: string; backupCodes: string[] }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    expect(enabled.status).toBe(200)
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "everyone"}'::jsonb`
    try {
      expect((await browser.json("GET", "/api/me")).body).toMatchObject({ twoFactorRequired: true })
      expect(
        (
          await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", {
            code: totp(secret),
          })
        ).status,
      ).toBe(200)
      expect((await browser.json("GET", "/api/me")).body).toMatchObject({
        twoFactorRequired: false,
      })

      const signIns = async () =>
        (
          await db.superuser`select count(*)::int as n from trail_events where action = 'auth.signed_in' and entity_id = ${person.userId}`
        )[0].n
      const before = await signIns()
      const laptop = new Browser(origin)
      expect((await laptop.signIn(person.email, PASSWORD)).body).toMatchObject({
        _tag: "SecondFactor",
      })
      expect(await laptop.me()).toBe(401)
      expect(await signIns()).toBe(before)
      const wrong = await laptop.json("POST", "/api/auth/sign-in/second-factor", {
        method: "backup_code",
        code: "nope",
      })
      expect(wrong.status).toBe(401)
      const passed = await laptop.json("POST", "/api/auth/sign-in/second-factor", {
        method: "backup_code",
        code: enabled.body.backupCodes[0],
      })
      expect(passed.body).toMatchObject({ _tag: "SignedIn", twoFactorRequired: false })
      expect(await signIns()).toBe(before + 1)
      expect(await laptop.me()).toBe(200)
    } finally {
      await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
    }
  })
})

describe("the provider's session behind core's", () => {
  test("a leftover provider cookie and a right code sign nobody in", async () => {
    const person = await addPerson(db, owner, "Lea Leftover", "member")
    const browser = await signedIn(person)
    const enabled = await browser.json<{ totpURI: string }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    expect(
      (
        await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", {
          code: totp(secret),
        })
      ).status,
    ).toBe(200)
    // Enrolling replaced Better Auth's session; core follows it, so the pages keep working.
    expect((await browser.send("GET", "/api/auth/builtin/passkey/list-user-passkeys")).status).toBe(
      200,
    )
    const [ref] =
      await db.superuser`select provider_session_ref as ref from auth_sessions where user_id = ${person.userId} and revoked_at is null`
    expect(
      (await db.superuser`select count(*)::int as n from session where id = ${ref.ref}`)[0].n,
    ).toBe(1)

    // Core's session runs out; the browser still holds Better Auth's cookie.
    await db.superuser`update auth_sessions set expires_at = now() - interval '1 second' where user_id = ${person.userId}`
    expect(await browser.me()).toBe(401)
    expect(
      (
        await db.superuser`select count(*)::int as n from session where user_id = ${person.userId}`
      )[0].n,
    ).toBe(0)
    const replayed = await browser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: totp(secret),
    })
    expect(replayed.status).toBe(401)
    expect(await browser.me()).toBe(401)
  })

  test("with a live provider session, a second step still needs the first", async () => {
    const person = await addPerson(db, owner, "Lou Live", "member")
    const browser = await signedIn(person)
    const enabled = await browser.json<{ totpURI: string }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", { code: totp(secret) })
    // Someone with a copy of every cookie but core's.
    const copy = new Browser(origin)
    for (const [name, value] of browser.cookies) {
      if (name !== "audit_session") copy.cookies.set(name, value)
    }
    const step = await copy.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: totp(secret),
    })
    expect(step.status).toBe(401)
    expect(await copy.me()).toBe(401)
  })
})

describe("a deactivated person", () => {
  test("with a second factor gets a wrong password's answer, and no reset link works", async () => {
    const person = await addPerson(db, owner, "Dee Factor", "member")
    const browser = await signedIn(person)
    const enabled = await browser.json<{ totpURI: string }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", { code: totp(secret) })
    const link = await runAs(db, system)(resetPassword(person.email))
    const token = new URL(link!.url).searchParams.get("token")!

    const ownerBrowser = await signedIn(owner)
    await ownerBrowser.send("POST", `/api/members/${person.userId}/deactivate`)
    const right = await new Browser(origin).json("POST", "/api/auth/sign-in/email", {
      email: person.email,
      password: PASSWORD,
    })
    const wrong = await new Browser(origin).json("POST", "/api/auth/sign-in/email", {
      email: person.email,
      password: "not the password",
    })
    expect(right).toEqual(wrong)
    expect(right.status).toBe(401)
    const reset = await new Browser(origin).send("POST", "/api/auth/password-reset", {
      token,
      password: "a fresh long passphrase",
    })
    expect(reset.status).toBe(422)
  })
})

describe("turning the second factor off", () => {
  test("no session counts as having passed one any more", async () => {
    const person = await addPerson(db, owner, "Dov Disable", "member")
    const browser = await signedIn(person)
    const enabled = await browser.json<{ totpURI: string }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", { code: totp(secret) })
    await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "everyone"}'::jsonb`
    try {
      expect((await browser.json("GET", "/api/me")).body).toMatchObject({
        twoFactorRequired: false,
      })
      expect(
        (await browser.send("POST", "/api/auth/builtin/two-factor/disable", { password: PASSWORD }))
          .status,
      ).toBe(200)
      expect((await browser.json("GET", "/api/me")).body).toMatchObject({ twoFactorRequired: true })
    } finally {
      await db.superuser`update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
    }
  })
})

describe("trusted devices", () => {
  const enrol = async (browser: Browser) => {
    const enabled = await browser.json<{ totpURI: string }>(
      "POST",
      "/api/auth/builtin/two-factor/enable",
      { password: PASSWORD },
    )
    const secret = new URL(enabled.body.totpURI).searchParams.get("secret") ?? ""
    await browser.send("POST", "/api/auth/builtin/two-factor/verify-totp", { code: totp(secret) })
    return secret
  }

  test("a reset second factor is not skipped by a device trusted after the old one", async () => {
    const person = await addPerson(db, owner, "Tia Trusted", "member")
    const secret = await enrol(await signedIn(person))
    // Someone who knew the password and the old factor trusts their own device.
    const theirs = new Browser(origin)
    expect((await theirs.signIn(person.email, PASSWORD)).body).toMatchObject({
      _tag: "SecondFactor",
    })
    await theirs.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: totp(secret),
      trustDevice: true,
    })
    expect((await theirs.signIn(person.email, PASSWORD)).body).toMatchObject({ _tag: "SignedIn" })
    // Better Auth renews the trust cookie on each use: the latest one.
    const trusted = new Map(theirs.cookies)
    trusted.delete("audit_session")

    const ownerBrowser = await signedIn(owner)
    expect(
      (await ownerBrowser.send("POST", `/api/members/${person.userId}/reset-2fa`)).status,
    ).toBe(204)
    await enrol(await signedIn(person))
    const again = new Browser(origin)
    for (const [name, value] of trusted) again.cookies.set(name, value)
    expect((await again.signIn(person.email, PASSWORD)).body).toMatchObject({
      _tag: "SecondFactor",
    })
  })
})

describe("changing the password", () => {
  test("signing out elsewhere closes the other browsers' live updates at once", async () => {
    const person = await addPerson(db, owner, "Paz Password", "member")
    const here = await signedIn(person)
    const elsewhere = await signedIn(person)
    const live = await subscribe(elsewhere)
    expect(live.accepted).toBe(true)
    const changed = await here.send("POST", "/api/auth/builtin/change-password", {
      currentPassword: PASSWORD,
      newPassword: "another long passphrase",
      revokeOtherSessions: true,
    })
    expect(changed.status).toBe(200)
    expect(await within(live.closed, 2_000)).not.toBe("pending")
    expect(await elsewhere.me()).toBe(401)
    expect(await here.me()).toBe(200)
  })
})

describe("signing out", () => {
  test("ends a session that cannot be used right now, so its token never works again", async () => {
    const person = await addPerson(db, owner, "Sid Signout", "member")
    const browser = await signedIn(person)
    // Waiting to be confirmed with its provider: a request without refresh refuses it.
    await db.superuser`update auth_sessions set revalidate_after = now() - interval '1 second' where user_id = ${person.userId}`
    const token = browser.cookies.get("audit_session")!
    expect((await browser.send("POST", "/api/auth/sign-out")).status).toBe(200)
    const [left] = await db.superuser`
      select count(*)::int as n from auth_sessions where user_id = ${person.userId} and revoked_at is null`
    expect(left.n).toBe(0)
    // Even once the provider would have confirmed it, the copied token stays dead.
    await db.superuser`update auth_sessions set revalidate_after = null where user_id = ${person.userId}`
    expect(
      await fetch(`${origin}/api/me`, {
        headers: { ...browser.headers(), cookie: `audit_session=${token}` },
      }).then((r) => r.status),
    ).toBe(401)
  })

  test("a planted ended session does not shadow a live one", async () => {
    const person = await addPerson(db, owner, "Pam Planted", "member")
    const old = await signedIn(person)
    const ended = old.cookies.get("audit_session")!
    await old.send("POST", "/api/auth/sign-out")
    const browser = await signedIn(person)
    const ours = browser.cookies.get("audit_session")!
    const status = (cookie: string) =>
      fetch(`${origin}/api/me`, { headers: { ...browser.headers(), cookie } }).then((r) => r.status)
    expect(await status(`audit_session=${ended}; audit_session=${ours}`)).toBe(200)
  })
})

describe("cookies", () => {
  test("a planted cookie of our name does not shadow ours; sign-out clears ours only", async () => {
    const browser = await signedIn(member)
    const ours = browser.cookie()
    const planted = (cookie: string) =>
      fetch(`${origin}/api/me`, { headers: { ...browser.headers(), cookie } }).then((r) => r.status)
    expect(await planted(`audit_session=from-a-parent-domain; ${ours}`)).toBe(200)
    expect(await planted(`${ours}; audit_session=from-a-parent-domain`)).toBe(200)
    expect(await planted("audit_session=from-a-parent-domain")).toBe(401)
    const out = await browser.send("POST", "/api/auth/sign-out")
    expect(out.status).toBe(200)
    expect(out.headers.getSetCookie().map((header) => header.split("=")[0])).toEqual([
      "audit_session",
    ])
    expect(await planted(ours)).toBe(401)
  })
})

describe("unsaved edits at sign-out", () => {
  const editorOf = async (name: string) => {
    const person = await addPerson(db, owner, name, "member")
    await db.superuser`insert into access_entries (resource_id, principal_type, principal_id, role, granted_by) values (${docId}, 'user', ${person.userId}, 'editor', ${owner.userId})`
    const browser = await signedIn(person)
    const editing = coEdit(browser, docId)
    expect(await editing.authenticated).toBe(true)
    return { person, browser, editing }
  }
  const stored = async () =>
    (await db.superuser`select content_text from docs where id = ${docId}`)[0]
      .content_text as string

  test("signing out within the save delay still saves them", async () => {
    const { browser, editing } = await editorOf("Ada Afterword")
    editing.type("typed just before signing out")
    expect((await browser.send("POST", "/api/auth/sign-out")).status).toBe(200)
    expect(await within(editing.closed, 2_000)).not.toBe("pending")
    // The store runs on a 2 s debounce with no event to wait for: real time is the only signal.
    await Bun.sleep(2_500)
    expect(await stored()).toContain("typed just before signing out")
    editing.destroy()
  })

  test("but not for someone whose access was taken away first", async () => {
    const { person, browser, editing } = await editorOf("Rex Removed")
    editing.type("typed after losing access")
    // Deactivated in the database alone, so only the sign-out ends the session.
    await db.superuser`update user_profiles set deactivated_at = now() where user_id = ${person.userId}`
    await browser.send("POST", "/api/auth/sign-out")
    await Bun.sleep(2_500)
    expect(await stored()).not.toContain("typed after losing access")
    editing.destroy()
  })
})

describe("revoked and deactivated people", () => {
  test("lose HTTP, live updates and editing at once; an unsaved edit is not written", async () => {
    const editor = await addPerson(db, owner, "Eve Editor", "member")
    await db.superuser`insert into access_entries (resource_id, principal_type, principal_id, role, granted_by) values (${docId}, 'user', ${editor.userId}, 'editor', ${owner.userId})`
    const browser = await signedIn(editor)
    const live = await subscribe(browser)
    const editing = coEdit(browser, docId)
    expect(await editing.authenticated).toBe(true)
    editing.type("written after the revocation")
    const ownerBrowser = await signedIn(owner)
    expect(
      (await ownerBrowser.send("POST", `/api/members/${editor.userId}/revoke-sessions`)).status,
    ).toBe(204)
    expect(await within(live.closed, 2_000)).not.toBe("pending")
    expect(await within(editing.closed, 2_000)).not.toBe("pending")
    expect(await browser.me()).toBe(401)
    // The store runs on a 2 s debounce with no event to wait for: real time is the only signal.
    await Bun.sleep(2_500)
    const [row] = await db.superuser`select content_text from docs where id = ${docId}`
    expect(row.content_text).not.toContain("written after the revocation")
    editing.destroy()

    const again = await signedIn(editor)
    const socket = await subscribe(again)
    await ownerBrowser.send("POST", `/api/members/${editor.userId}/deactivate`)
    expect(await within(socket.closed, 2_000)).not.toBe("pending")
    expect(await again.me()).toBe(401)
    expect((await new Browser(origin).signIn(editor.email, PASSWORD)).status).toBe(401)
  }, 30_000)
})
