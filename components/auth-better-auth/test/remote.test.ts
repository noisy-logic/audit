/**
 * The component inside the real server against real Better Auth servers in this process: plain,
 * and with better-auth-scjwt in its binding modes and both placements. Owner's connection test
 * and switch, mail and password with and without two-factor, their site's own session, people
 * they ban or delete, sign-out there, and revalidation, all through the app's HTTP API.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { buildComponent } from "@audit/component-sdk/build"
import { Browser, freePort, switchProvider } from "@audit/server/test/auth-helpers.ts"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { join } from "node:path"
import { startTheirServer, type TheirServer, totp } from "./their-server.ts"

setDefaultTimeout(60_000)

const THEIRS = "their-password-1"
const PLATFORM = '"Linux"'

let db: TestDatabase
let running: RunningServer
let origin = ""
let owner: Person
let member: Person
// People with roles in single tests; invites are accepted only under the built-in provider.
let totpPerson: Person
let banned: Person
let removed: Person
let unverified: Person
let headerPerson: Person
let moved: Person
let ownerBrowser: Browser
/** The owner's password with the provider active right now. */
let ownerPassword = PASSWORD
const servers: Array<TheirServer> = []

beforeAll(async () => {
  db = await makeTestDatabase()
  const built = await buildComponent({
    dir: join(import.meta.dir, ".."),
    outDir: db.config.componentsDir,
  })
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer(
    {
      ...db.config,
      port,
      url: new URL(origin),
      trustProxy: true,
      trustProxyHops: 1,
      // Their servers listen on the loopback address.
      authAllowPrivateUrls: true,
    },
    { gracefulStopMs: 500 },
  )
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mo Member", "member")
  totpPerson = await addPerson(db, owner, "Tia Totp", "member")
  banned = await addPerson(db, owner, "Ben Banned", "member")
  removed = await addPerson(db, owner, "Rae Removed", "member")
  unverified = await addPerson(db, owner, "Una Unverified", "member")
  headerPerson = await addPerson(db, owner, "Hal Header", "member")
  moved = await addPerson(db, owner, "Mel Moved", "member")
  ownerBrowser = new Browser(origin)
  expect((await ownerBrowser.signIn(owner.email, PASSWORD)).status).toBe(200)
  const installed = await ownerBrowser.json(
    "POST",
    "/api/admin/components/install",
    { file: built.file.slice(built.file.lastIndexOf("/") + 1) },
    await ownerBrowser.proof("components.manage", { password: PASSWORD }),
  )
  expect(installed.status).toBe(200)
}, 120_000)

afterAll(async () => {
  for (const server of servers) await server.stop()
  await running?.stop()
  await db?.drop()
})

const confirm = () => ownerBrowser.proof("auth.settings", { password: ownerPassword })

const settingsFor = (their: TheirServer, extra: Record<string, unknown> = {}) => ({
  baseUrl: their.url,
  sessionCookie: "better-auth.session_token",
  sharedSession: true,
  siteName: "Acme",
  ...extra,
})

/** Their server with the owner and the member, and the app switched to it. */
const connect = async (options: Parameters<typeof startTheirServer>[0], extra = {}) => {
  const their = startTheirServer(options)
  servers.push(their)
  their.trusted.push(origin)
  await their.addPerson(owner.email, THEIRS)
  await their.addPerson(member.email, THEIRS)
  const switched = await switchProvider(ownerBrowser, "auth-better-auth", {
    settings: settingsFor(their, extra),
    linkByEmail: true,
    test: { _tag: "Credentials", email: owner.email, password: THEIRS },
    confirm,
  })
  expect(switched.tested.status).toBe(200)
  expect(switched.activated.status).toBe(204)
  ownerPassword = THEIRS
  ownerBrowser = new Browser(origin)
  expect((await ownerBrowser.signIn(owner.email, THEIRS)).status).toBe(200)
  return their
}

/** Makes the app ask their server about every session at the next request. */
const dueForRevalidation = () =>
  db.superuser`update auth_sessions set revalidate_after = now() - interval '1 second' where revoked_at is null`

/** Their session cookie, as their own site sets it for this browser. */
const signInAtTheirSite = async (their: TheirServer, browser: Browser, email: string) => {
  const response = await fetch(`${their.api}/sign-in/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": browser.userAgent,
      "sec-ch-ua-platform": PLATFORM,
      "x-forwarded-for": browser.ip,
    },
    body: JSON.stringify({ email, password: THEIRS }),
  })
  expect(response.status).toBe(200)
  const cookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";", 1)[0] ?? "")
    .find((pair) => pair.startsWith("better-auth.session_token="))
  return cookie?.slice("better-auth.session_token=".length) ?? ""
}

/** "Continue with your Acme session", as the browser does it. */
const continueWithTheirSession = async (browser: Browser, extra: Record<string, string> = {}) => {
  const started = await browser.json<{ url: string }>("POST", "/api/auth/redirect/start", {
    purpose: "sign_in",
  })
  expect(started.status).toBe(200)
  const target = new URL(started.body.url)
  expect(target.origin).toBe(origin)
  return browser.send("GET", `${target.pathname}${target.search}`, undefined, {
    "sec-ch-ua-platform": PLATFORM,
    ...extra,
  })
}

/** The page after their session came back: whom it continues as, then the person's yes. */
const confirmContinue = async (browser: Browser, email: string) => {
  const shown = await browser.json("GET", "/api/auth/redirect/continue")
  expect(shown.body).toMatchObject({ email, returnTo: "/" })
  const continued = await browser.json("POST", "/api/auth/redirect/continue")
  expect(continued.body).toMatchObject({ _tag: "SignedIn" })
}

describe("without better-auth-scjwt", () => {
  let their: TheirServer

  test("the connection test names what to change, then passes", async () => {
    const draft = startTheirServer()
    servers.push(draft)
    const saved = await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/auth-better-auth/settings",
      { settings: settingsFor(draft, { basePath: "/wrong" }) },
      await confirm(),
    )
    expect(saved.status).toBe(200)
    const wrongPath = await ownerBrowser.json<{
      ok: boolean
      checks: Array<{ message: { en: string } }>
    }>("POST", "/api/auth/providers/auth-better-auth/check")
    expect(wrongPath.body.ok).toBe(false)
    expect(wrongPath.body.checks[0]?.message.en).toContain("base path")

    await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/auth-better-auth/settings",
      { settings: settingsFor(draft) },
      await confirm(),
    )
    const untrusted = await ownerBrowser.json<{
      ok: boolean
      checks: Array<{ ok: boolean; message: { en: string } }>
    }>("POST", "/api/auth/providers/auth-better-auth/check")
    expect(untrusted.body.ok).toBe(false)
    expect(untrusted.body.checks.at(-1)?.message.en).toContain(`add it to trustedOrigins`)

    draft.trusted.push(origin)
    const passing = await ownerBrowser.json<{ ok: boolean }>(
      "POST",
      "/api/auth/providers/auth-better-auth/check",
    )
    expect(passing.body.ok).toBe(true)

    // Nothing of a refused address reaches a member's eyes: the test is the owner's alone.
    const memberBrowser = new Browser(origin)
    expect((await memberBrowser.signIn(member.email, PASSWORD)).status).toBe(200)
    expect(
      (await memberBrowser.send("POST", "/api/auth/providers/auth-better-auth/check")).status,
    ).toBe(403)
  })

  test("the owner switches; people sign in with their mail and password there", async () => {
    their = await connect(undefined)
    expect(await ownerBrowser.me()).toBe(200)
    const memberBrowser = new Browser(origin)
    expect((await memberBrowser.signIn(member.email, THEIRS)).status).toBe(200)
    expect(await memberBrowser.me()).toBe(200)
    expect((await new Browser(origin).signIn(member.email, "not-it")).status).toBe(401)
    // Nothing of theirs reaches the browser.
    expect([...memberBrowser.cookies.keys()].every((name) => name.startsWith("audit_"))).toBe(true)
    // The session is asked again in the background and still holds.
    await dueForRevalidation()
    expect(await memberBrowser.me()).toBe(200)
  })

  test("a second step there is asked here, and counts as a second factor", async () => {
    const person = totpPerson
    await their.addPerson(person.email, THEIRS)
    const secret = await their.enableTotp(person.email, THEIRS)
    const browser = new Browser(origin)
    const first = await browser.signIn(person.email, THEIRS)
    expect(first.body).toEqual({ _tag: "SecondFactor", methods: ["totp", "backup_code"] })
    const second = await browser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: totp(secret),
    })
    expect(second.status).toBe(200)
    const [row] =
      await db.superuser`select mfa_at from auth_sessions where user_id = ${person.userId} and revoked_at is null`
    expect(row.mfa_at).not.toBeNull()

    // Confirming it is them: with two-factor on there, the password alone proves nobody.
    expect(await browser.proof("auth.settings", { password: THEIRS })).toEqual({})
    const later = await browser.json("POST", "/api/auth/reauthenticate", {
      action: "auth.settings",
      password: THEIRS,
    })
    expect(JSON.stringify(later.body)).toContain("code")
    expect(
      await browser.proof("auth.settings", { password: THEIRS, code: totp(secret) }),
    ).toHaveProperty("reauth-proof")
  })

  test("confirming it is you takes no password of another account at their server", async () => {
    await their.addPerson(moved.email, THEIRS)
    const browser = new Browser(origin)
    expect((await browser.signIn(moved.email, THEIRS)).status).toBe(200)
    // Their address for Mel moves on; someone registers the address the app knows her by, with
    // their own password and two-factor.
    const theirs = their.tables.user!.find((row) => row.email === moved.email)!
    await (
      await their.auth.$context
    ).internalAdapter.updateUser(String(theirs.id), {
      email: "mel.elsewhere@example.test",
    })
    const intruder = "the intruder's password"
    await their.addPerson(moved.email, intruder)
    const secret = await their.enableTotp(moved.email, intruder)
    expect(await browser.proof("auth.settings", { password: intruder })).toEqual({})
    expect(
      await browser.proof("auth.settings", { password: intruder, code: totp(secret) }),
    ).toEqual({})
  })

  test("someone they ban or delete is out here at the next check, and cannot sign in", async () => {
    const bannedThere = await their.addPerson(banned.email, THEIRS)
    const removedThere = await their.addPerson(removed.email, THEIRS)
    const bannedBrowser = new Browser(origin)
    expect((await bannedBrowser.signIn(banned.email, THEIRS)).status).toBe(200)
    const removedBrowser = new Browser(origin)
    expect((await removedBrowser.signIn(removed.email, THEIRS)).status).toBe(200)

    await their.ban(bannedThere)
    await their.remove(removedThere)
    await dueForRevalidation()
    expect(await bannedBrowser.me()).toBe(401)
    expect(await removedBrowser.me()).toBe(401)
    expect((await new Browser(origin).signIn(banned.email, THEIRS)).status).toBe(401)
    expect((await new Browser(origin).signIn(removed.email, THEIRS)).status).toBe(401)
  })

  test("a proxy, a firewall or a maintenance page in their place signs nobody out and locks nobody out", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    const failures = async () =>
      (
        await db.superuser`select count(*)::int as n from trail_events
          where action = 'auth.sign_in_failed' and meta->'details'->>'email' = ${member.email}`
      )[0].n as number
    const failedBefore = await failures()
    const impostors: Array<() => Response> = [
      () => Response.json({ message: "Forbidden" }, { status: 403 }),
      () => new Response("Unauthorized", { status: 401 }),
      () => Response.json({ error: "bad request" }, { status: 400 }),
      () => new Response(null, { status: 404 }),
      () => new Response("<h1>Back soon</h1>", { headers: { "content-type": "text/html" } }),
      () => Response.json({}),
    ]
    for (const impostor of impostors) {
      their.answerInstead(impostor)
      await dueForRevalidation()
      expect(await browser.me()).toBe(503)
      expect((await new Browser(origin).signIn(member.email, THEIRS)).status).toBe(503)
    }
    their.answerInstead(null)
    expect(await failures()).toBe(failedBefore)
    await dueForRevalidation()
    expect(await browser.me()).toBe(200)
    // Their own refusal still counts as one.
    expect((await new Browser(origin).signIn(member.email, "not-it")).status).toBe(401)
    expect(await failures()).toBe(failedBefore + 1)
  })

  test("an address they have not verified links nobody", async () => {
    const person = unverified
    await their.addPerson(person.email, THEIRS, false)
    expect((await new Browser(origin).signIn(person.email, THEIRS)).status).toBe(401)
  })

  test("signing out here ends the session there", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    const [link] =
      await db.superuser`select subject from identity_links where user_id = ${member.userId} and provider = 'auth-better-auth' and issuer = ${their.api}`
    const before = their.sessionsOf(link.subject)
    expect((await browser.send("POST", "/api/auth/sign-out")).status).toBeLessThan(300)
    expect(their.sessionsOf(link.subject)).toBe(before - 1)
  })

  test("continues with the session their own site set; only that cookie is read", async () => {
    const browser = new Browser(origin)
    const token = await signInAtTheirSite(their, browser, member.email)

    // A second cookie of that name, planted for a longer path by a sibling host, is sent first:
    // with two, the app trusts neither.
    const planted = new Browser(origin)
    const attackers = await signInAtTheirSite(their, planted, owner.email)
    // The planted value first, the browser's own after it, under one name.
    planted.cookies.set(
      "better-auth.session_token",
      `${attackers}; better-auth.session_token=${token}`,
    )
    expect((await continueWithTheirSession(planted)).headers.get("location")).toBe(
      "/sign-in?error=refused",
    )

    browser.cookies.set("better-auth.session_token", token)
    const back = await continueWithTheirSession(browser)
    expect(back.status).toBe(302)
    // Their cookie may have been set by any host of the parent domain: nobody is signed in until
    // the person saw whom it continues as and said yes.
    expect(back.headers.get("location")).toBe("/sign-in?continue=1")
    expect(await browser.me()).toBe(401)
    await confirmContinue(browser, member.email)
    expect(await browser.me()).toBe(200)
    const names = back.headers.getSetCookie().map((header) => header.split("=", 1)[0])
    expect(names.every((name) => name?.startsWith("audit_"))).toBe(true)
    expect(browser.cookies.get("better-auth.session_token")).toBe(token)
    // Said no: nothing is left to continue with.
    const declined = new Browser(origin)
    declined.cookies.set("better-auth.session_token", token)
    await continueWithTheirSession(declined)
    expect((await declined.send("DELETE", "/api/auth/redirect/continue")).status).toBe(204)
    expect((await declined.send("POST", "/api/auth/redirect/continue")).status).toBe(401)
    expect(await declined.me()).toBe(401)

    // Without their session there is nothing to continue with.
    const stranger = new Browser(origin)
    expect((await continueWithTheirSession(stranger)).headers.get("location")).toBe(
      "/sign-in?error=refused",
    )
  })
})

describe("with better-auth-scjwt, tokens in a cookie", () => {
  test("dynamic: mail and password, revalidation and their site's session", async () => {
    const their = await connect({ scjwt: { mode: "dynamic" } })
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    await dueForRevalidation()
    expect(await browser.me()).toBe(200)

    // Their site's session: the same browser, though the app asks from another address.
    const atTheirSite = new Browser(origin)
    atTheirSite.cookies.set(
      "better-auth.session_token",
      await signInAtTheirSite(their, atTheirSite, member.email),
    )
    expect((await continueWithTheirSession(atTheirSite)).headers.get("location")).toBe(
      "/sign-in?continue=1",
    )
    await confirmContinue(atTheirSite, member.email)
    await dueForRevalidation()
    expect(await atTheirSite.me()).toBe(200)

    // A copied token from another network (/24) and another browser is refused there, so here too.
    const thief = new Browser(origin, "Mozilla/5.0 (Windows NT 10.0) Firefox/140.0")
    Object.assign(thief, { ip: "198.51.100.7" })
    thief.cookies.set(
      "better-auth.session_token",
      atTheirSite.cookies.get("better-auth.session_token")!,
    )
    expect((await continueWithTheirSession(thief)).headers.get("location")).toBe(
      "/sign-in?error=refused",
    )
  })

  test("strict: works while the browser keeps its address; another address is refused", async () => {
    const their = await connect({ scjwt: { mode: "strict" } })
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    await dueForRevalidation()
    expect(await browser.me()).toBe(200)

    const atTheirSite = new Browser(origin)
    const token = await signInAtTheirSite(their, atTheirSite, member.email)
    atTheirSite.cookies.set("better-auth.session_token", token)
    expect((await continueWithTheirSession(atTheirSite)).headers.get("location")).toBe(
      "/sign-in?continue=1",
    )
    await confirmContinue(atTheirSite, member.email)

    // The platform is part of the binding: a request without it is another browser there.
    const noPlatform = new Browser(origin)
    Object.assign(noPlatform, { ip: atTheirSite.ip })
    noPlatform.cookies.set("better-auth.session_token", token)
    const started = await noPlatform.json<{ url: string }>("POST", "/api/auth/redirect/start", {
      purpose: "sign_in",
    })
    const target = new URL(started.body.url)
    const refused = await noPlatform.send("GET", `${target.pathname}${target.search}`)
    expect(refused.headers.get("location")).toBe("/sign-in?error=refused")
  })
})

describe("with better-auth-scjwt, tokens in a header", () => {
  test("mail and password, the second step, revalidation and sign-out", async () => {
    const their = await connect(
      { scjwt: { mode: "strict", header: true } },
      { headerTokens: true, sharedSession: false },
    )
    const person = headerPerson
    const subject = await their.addPerson(person.email, THEIRS)
    const secret = await their.enableTotp(person.email, THEIRS)
    const browser = new Browser(origin)
    expect((await browser.signIn(person.email, THEIRS)).body).toMatchObject({
      _tag: "SecondFactor",
    })
    expect(
      (
        await browser.json("POST", "/api/auth/sign-in/second-factor", {
          method: "totp",
          code: totp(secret),
        })
      ).status,
    ).toBe(200)
    await dueForRevalidation()
    expect(await browser.me()).toBe(200)
    const before = their.sessionsOf(subject)
    expect((await browser.send("POST", "/api/auth/sign-out")).status).toBeLessThan(300)
    expect(their.sessionsOf(subject)).toBe(before - 1)
  })

  test("their server down: sign-in answers unavailable, sessions hold until they must be checked", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    const their = servers.at(-1)!
    await their.stop()
    expect((await new Browser(origin).signIn(member.email, THEIRS)).status).toBe(503)
    expect(await browser.me()).toBe(200)
    await dueForRevalidation()
    expect(await browser.me()).toBe(503)
  })
})
