/**
 * The component inside the real server against an OpenID Connect issuer written for the test
 * (`their-issuer.ts`) that can misbehave. The owner's connection test and switch, the code flow,
 * every token that must be refused, key rotation, the allow-list, a second factor, confirming it is
 * you, signing out there and the issuer going down, all through the app's HTTP API.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  setSystemTime,
  test,
} from "bun:test"
import { buildComponent } from "@audit/component-sdk/build"
import { Browser, callbackPath, freePort } from "@audit/server/test/auth-helpers.ts"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { join } from "node:path"
import { type Misbehaviour, startTheirIssuer, type TheirIssuer } from "./their-issuer.ts"

setDefaultTimeout(60_000)

const CLIENT_ID = "audit"
const CLIENT_SECRET = "their-client-secret"

let db: TestDatabase
let running: RunningServer
let origin = ""
let owner: Person
let member: Person
let unverified: Person
let other: Person
let issuer: TheirIssuer
let ownerBrowser: Browser
/** Whether the owner confirms with the built-in password or at the issuer. */
let confirmAtIssuer = false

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
      // The issuer listens on the loopback address.
      authAllowPrivateUrls: true,
    },
    { gracefulStopMs: 500 },
  )
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mo Member", "member")
  unverified = await addPerson(db, owner, "Una Unverified", "member")
  other = await addPerson(db, owner, "Oz Other", "member")
  issuer = await startTheirIssuer(CLIENT_ID, CLIENT_SECRET)
  issuer.add({ email: owner.email })
  issuer.add({ email: member.email })
  issuer.add({ email: unverified.email, emailVerified: false })
  issuer.add({ email: other.email })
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
  await issuer?.stop()
  await running?.stop()
  await db?.drop()
})

/**
 * A redirect flow as the browser goes through it, with `email` signed in at the issuer: the app's
 * start, the issuer's authorization, the app's callback. The callback's answer and the request.
 */
const flow = async (browser: Browser, email: string, body: Record<string, unknown>) => {
  issuer.signIn(email)
  const started = await browser.json<{ url: string }>("POST", "/api/auth/redirect/start", body)
  expect(started.status).toBe(200)
  const authorized = await fetch(started.body.url, { redirect: "manual" })
  expect(authorized.status).toBe(302)
  const back = new URL(authorized.headers.get("location")!)
  expect(back.origin).toBe(origin)
  const callback = `${back.pathname}${back.search}`
  const done = await browser.send("GET", callback)
  return {
    location: done.headers.get("location") ?? "",
    authorization: new URL(started.body.url).searchParams,
    callback,
  }
}

const signIn = (browser: Browser, email: string) => flow(browser, email, { purpose: "sign_in" })

/** A fresh proof for the sign-in settings, the way the active provider confirms. */
const confirm = async (): Promise<Record<string, string>> => {
  if (!confirmAtIssuer) return ownerBrowser.proof("auth.settings", { password: PASSWORD })
  const { location } = await flow(ownerBrowser, owner.email, {
    purpose: "reauthenticate",
    action: "auth.settings",
    returnTo: "/settings",
  })
  const proof = new URLSearchParams(location.split("#")[1]).get("reauth")
  expect(proof).not.toBeNull()
  return { "reauth-proof": proof! }
}

const settings = (extra: Record<string, unknown> = {}) => ({
  issuer: issuer.issuer,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  buttonLabel: "Sign in with Acme",
  ...extra,
})

const save = (values: Record<string, unknown>) =>
  confirm().then((proof) =>
    ownerBrowser.json<{ digest: string }>(
      "PUT",
      "/api/auth/providers/auth-oidc/settings",
      { settings: values, linkByEmail: true },
      proof,
    ),
  )

/** Saves, tests with the owner at the issuer, activates; the owner signs in again. */
const apply = async (values: Record<string, unknown>) => {
  const saved = await save(values)
  expect(saved.status).toBe(200)
  const tested = await flow(ownerBrowser, owner.email, {
    purpose: "test",
    provider: "auth-oidc",
    returnTo: "/settings",
  })
  expect(tested.location).toBe("/settings#test=ok")
  const activated = await ownerBrowser.json(
    "POST",
    "/api/auth/providers/auth-oidc/activate",
    { digest: saved.body.digest },
    await confirm(),
  )
  expect(activated.status).toBe(204)
  confirmAtIssuer = true
  ownerBrowser = new Browser(origin)
  expect((await signIn(ownerBrowser, owner.email)).location).toBe("/")
}

/** Audit entries of `action` the provider's refusals wrote. */
const refusals = async (action: string) =>
  (
    await db.superuser`select count(*)::int as n from trail_events
      where action = ${action} and meta->'details'->>'reason' like '%refused by the provider%'`
  )[0].n as number

const check = async () =>
  (
    await ownerBrowser.json<{
      ok: boolean
      checks: Array<{ ok: boolean; message: { en: string } }>
    }>("POST", "/api/auth/providers/auth-oidc/check")
  ).body

/** Signs `person` in under `misbehaviour`; where the callback sent the browser. */
const signInWhile = async (misbehaviour: Misbehaviour, person: Person = member) => {
  issuer.misbehave(misbehaviour)
  try {
    const browser = new Browser(origin)
    const { location } = await signIn(browser, person.email)
    return { location, me: await browser.me() }
  } finally {
    issuer.misbehave({})
  }
}

describe("setting it up", () => {
  test("a multi-tenant issuer is refused with the reason", async () => {
    for (const multi of [
      "https://login.microsoftonline.com/common/v2.0",
      "https://login.microsoftonline.com/organizations/v2.0",
      "https://login.microsoftonline.com/{tenantid}/v2.0",
    ]) {
      const saved = await save(settings({ issuer: multi }))
      expect(saved.status).toBe(422)
      expect(JSON.stringify(saved.body)).toContain("multi-tenant issuer")
    }
    // HMAC is never one of the algorithms an owner may allow.
    const hmac = await save(settings({ algorithms: ["HS256"] }))
    expect(hmac.status).toBe(422)
  })

  test("the connection test names an issuer that is not exactly the one set, then passes", async () => {
    expect((await save(settings({ clientSecret: "wrong" }))).status).toBe(200)
    issuer.misbehave({ discoveryIssuer: `${issuer.issuer}/` })
    const wrongIssuer = await check()
    issuer.misbehave({})
    expect(wrongIssuer.ok).toBe(false)
    expect(wrongIssuer.checks[0]?.message.en).toContain(`names the issuer ${issuer.issuer}/`)

    const wrongSecret = await check()
    expect(wrongSecret.ok).toBe(false)
    expect(wrongSecret.checks.find((step) => !step.ok)?.message.en).toContain("invalid_client")

    expect((await save(settings({ signOutThere: true }))).status).toBe(200)
    const passing = await check()
    expect(passing.checks.every((step) => step.ok)).toBe(true)
    expect(passing.ok).toBe(true)
  })

  test("the owner tests and switches; people sign in with the code flow", async () => {
    await apply(settings())
    const browser = new Browser(origin)
    const { location, authorization } = await signIn(browser, member.email)
    expect(location).toBe("/")
    expect(await browser.me()).toBe(200)
    expect(authorization.get("response_type")).toBe("code")
    expect(authorization.get("code_challenge_method")).toBe("S256")
    expect(authorization.get("code_challenge")).toMatch(/^[\w-]{43}$/)
    expect(authorization.get("nonce")).not.toBeNull()
    expect(authorization.get("prompt")).toBeNull()
    expect(authorization.get("scope")).toBe("openid")
    // Nothing of the issuer's reaches the browser.
    expect([...browser.cookies.keys()].every((name) => name.startsWith("audit_"))).toBe(true)
  })
})

describe("what is refused", () => {
  test("tokens that do not check out sign nobody in", async () => {
    const cases: Array<[string, Misbehaviour]> = [
      ["another issuer", { issuer: "http://127.0.0.1:1/realms/acme" }],
      ["another audience", { audience: "someone-else" }],
      ["another nonce", { nonce: "not-this-flow" }],
      ["alg none", { signing: "none" }],
      ["no signature", { signing: "unsigned" }],
      ["HMAC with the public key", { signing: "hmac-public-key" }],
      ["a key it does not publish", { signing: "unpublished-key" }],
      ["expired", { expired: true }],
    ]
    const before = await refusals("auth.sign_in_failed")
    for (const [name, misbehaviour] of cases) {
      expect({ name, ...(await signInWhile(misbehaviour)) }).toEqual({
        name,
        location: "/sign-in?error=refused",
        me: 401,
      })
    }
    // Each one is in the audit trail, though it names nobody.
    expect((await refusals("auth.sign_in_failed")) - before).toBe(cases.length)
    // And it still works when the issuer behaves.
    expect((await signInWhile({})).location).toBe("/")
  })

  test("a hostile draft issuer gets no code of the active one (mix-up)", async () => {
    const hostile = await startTheirIssuer(CLIENT_ID, CLIENT_SECRET)
    try {
      // The owner tests a draft with a hostile issuer while the honest one signs people in.
      expect((await save(settings({ issuer: hostile.issuer }))).status).toBe(200)
      const tested = await ownerBrowser.json<{ url: string }>("POST", "/api/auth/redirect/start", {
        purpose: "test",
        provider: "auth-oidc",
        returnTo: "/settings",
      })
      const ownersState = new URL(tested.body.url).searchParams.get("state")!
      // The attacker's own sign-in: its nonce and PKCE challenge, for the honest issuer.
      const attacker = new Browser(origin)
      const theirs = await attacker.json<{ url: string }>("POST", "/api/auth/redirect/start", {
        purpose: "sign_in",
      })
      // The hostile issuer sends the owner's browser on to the honest one with the owner's state;
      // the honest one sends no `iss` back.
      const forwarded = new URL(theirs.body.url)
      forwarded.searchParams.set("state", ownersState)
      issuer.signIn(owner.email)
      issuer.misbehave({ omitIss: true })
      const authorized = await fetch(forwarded, { redirect: "manual" })
      const back = new URL(authorized.headers.get("location")!)
      const done = await ownerBrowser.send("GET", `${back.pathname}${back.search}`)
      expect(done.headers.get("location")).toBe("/settings#error=refused")
      expect(hostile.tokenRequests).toEqual([])
    } finally {
      issuer.misbehave({})
      await hostile.stop()
      expect((await save(settings())).status).toBe(200)
    }
  })

  test("a replayed callback, and a code replayed into another flow, are refused", async () => {
    const browser = new Browser(origin)
    issuer.misbehave({ acceptReplayedCodes: true })
    try {
      const first = await signIn(browser, member.email)
      expect(first.location).toBe("/")
      const replay = await browser.send("GET", first.callback)
      expect(replay.headers.get("location")).toBe("/sign-in?error=expired")

      // The code goes into a flow of the attacker's own browser: the issuer takes it, the nonce
      // in its token belongs to the other flow.
      const attacker = new Browser(origin)
      const started = await attacker.json<{ url: string }>("POST", "/api/auth/redirect/start", {
        purpose: "sign_in",
      })
      const state = new URL(started.body.url).searchParams.get("state")!
      const code = new URLSearchParams(first.callback.split("?")[1]).get("code")!
      const injected = await attacker.send(
        "GET",
        `${callbackPath(started.body.url)}?${new URLSearchParams({ code, state, iss: issuer.issuer })}`,
      )
      expect(injected.headers.get("location")).toBe("/sign-in?error=refused")
      expect(await attacker.me()).toBe(401)
    } finally {
      issuer.misbehave({})
    }
  })

  test("an address the issuer has not verified links nobody", async () => {
    expect((await signInWhile({}, unverified)).location).toMatch(/^\/sign-in\?error=/)
    expect((await signInWhile({}, unverified)).me).toBe(401)
    // Nor anyone not linked yet while the issuer does not vouch for their address.
    expect((await signInWhile({ emailVerified: false }, other)).me).toBe(401)
  })

  test("another subject for a linked address is someone else", async () => {
    expect((await signInWhile({})).me).toBe(200)
    const changed = await signInWhile({ subject: "someone-new" })
    expect(changed.location).toMatch(/^\/sign-in\?error=/)
    expect(changed.me).toBe(401)
  })
})

describe("keys, second factors and confirming", () => {
  test("a rotated key is fetched and used", async () => {
    expect((await signInWhile({})).me).toBe(200)
    await issuer.rotate()
    expect((await signInWhile({})).me).toBe(200)
  })

  test("an issuer without key ids: a rotation is picked up", async () => {
    expect((await signInWhile({ omitKid: true })).me).toBe(200)
    await issuer.rotate()
    expect((await signInWhile({ omitKid: true })).me).toBe(200)
  })

  test("keys that cannot be fetched make sign-in unavailable, never refused", async () => {
    expect((await signInWhile({})).me).toBe(200)
    await issuer.rotate()
    for (let i = 0; i < 2; i++) {
      expect((await signInWhile({ jwksDown: true })).location).toBe("/sign-in?error=unavailable")
    }
    // Sign-ins at once after a rotation share one fetch of the keys.
    const browsers = [new Browser(origin), new Browser(origin)]
    const both = await Promise.all(browsers.map((browser) => signIn(browser, member.email)))
    expect(both.map(({ location }) => location)).toEqual(["/", "/"])
  })

  test("a key the issuer withdrew is trusted for ten minutes at most", async () => {
    expect((await signInWhile({})).me).toBe(200)
    await issuer.rotate()
    setSystemTime(new Date(Date.now() + 11 * 60_000))
    try {
      expect((await signInWhile({ signWithWithdrawn: true })).location).toBe(
        "/sign-in?error=refused",
      )
      expect((await signInWhile({})).location).toBe("/")
    } finally {
      setSystemTime()
    }
  })

  test("amr with a second factor is recorded on the session", async () => {
    issuer.account(member.email).amr = ["pwd", "otp", "mfa"]
    try {
      const browser = new Browser(origin)
      expect((await signIn(browser, member.email)).location).toBe("/")
      const [row] =
        await db.superuser`select mfa_at from auth_sessions where user_id = ${member.userId} and revoked_at is null order by created_at desc limit 1`
      expect(row.mfa_at).not.toBeNull()
    } finally {
      issuer.account(member.email).amr = ["pwd"]
    }
  })

  test("confirming it is you signs in there again; an old auth_time is refused", async () => {
    const asked = await flow(ownerBrowser, owner.email, {
      purpose: "reauthenticate",
      action: "auth.settings",
      returnTo: "/settings",
    })
    expect(asked.authorization.get("prompt")).toBe("login")
    expect(asked.authorization.get("max_age")).toBe("0")
    expect(asked.location).toMatch(/^\/settings#reauth=[\w-]+$/)

    const before = await refusals("auth.reauthentication_failed")
    issuer.misbehave({ authTimeAgo: 600 })
    try {
      const stale = await flow(ownerBrowser, owner.email, {
        purpose: "reauthenticate",
        action: "auth.settings",
        returnTo: "/settings",
      })
      expect(stale.location).toBe("/settings#error=refused")
      expect((await refusals("auth.reauthentication_failed")) - before).toBe(1)
      // Nor a sign-in only seconds before the request: no tolerance.
      issuer.misbehave({ authTimeAgo: 5 })
      const recent = await flow(ownerBrowser, owner.email, {
        purpose: "reauthenticate",
        action: "auth.settings",
        returnTo: "/settings",
      })
      expect(recent.location).toBe("/settings#error=refused")
    } finally {
      issuer.misbehave({})
    }
    // Someone else at the issuer cannot confirm for the owner.
    const someoneElse = await flow(ownerBrowser, member.email, {
      purpose: "reauthenticate",
      action: "auth.settings",
      returnTo: "/settings",
    })
    expect(someoneElse.location).toBe("/settings#error=other_account")
  })
})

describe("allow-list and signing out", () => {
  test("only a listed domain or group signs in", async () => {
    issuer.account(owner.email).groups = ["staff"]
    issuer.account(other.email).groups = ["staff"]
    await apply(settings({ allowedDomains: ["allowed.test"], allowedGroups: ["staff"] }))
    expect((await signInWhile({}, member)).location).toBe("/sign-in?error=refused")
    expect((await signInWhile({}, other)).me).toBe(200)
    issuer.add({ email: "new@allowed.test" })
    // Allowed by its domain; nobody here has that address, so an admin links it.
    expect((await signInWhile({}, { ...member, email: "new@allowed.test" })).location).toMatch(
      /^\/sign-in\?error=(?!refused)/,
    )
  })

  test("signing out here sends the browser to end the session there", async () => {
    await apply(settings({ signOutThere: true }))
    const browser = new Browser(origin)
    issuer.account(other.email).groups = []
    expect((await signIn(browser, other.email)).location).toBe("/")
    const out = await browser.json<{ location: string | null }>("POST", "/api/auth/sign-out")
    expect(out.status).toBe(200)
    const page = new URL(out.body.location!)
    expect(`${page.origin}${page.pathname}`).toBe(`${issuer.issuer}/logout`)
    expect(page.searchParams.get("post_logout_redirect_uri")).toBe(`${origin}/sign-in`)
    expect(page.searchParams.get("client_id")).toBe(CLIENT_ID)
    expect(page.searchParams.get("id_token_hint")?.split(".")).toHaveLength(3)
    expect(await browser.me()).toBe(401)
  })

  test("the issuer down: sign-in is unavailable, sessions here keep working", async () => {
    const browser = new Browser(origin)
    expect((await signIn(browser, owner.email)).location).toBe("/")
    const started = await new Browser(origin).json<{ url: string }>(
      "POST",
      "/api/auth/redirect/start",
      { purpose: "sign_in" },
    )
    await issuer.stop()
    const late = new Browser(origin)
    const flowStart = await late.json<{ url: string }>("POST", "/api/auth/redirect/start", {
      purpose: "sign_in",
    })
    // The discovery is kept: the start works, the way back finds nobody to ask.
    expect(flowStart.status).toBe(200)
    const state = new URL(flowStart.body.url).searchParams.get("state")!
    const back = await late.send(
      "GET",
      `${callbackPath(flowStart.body.url)}?${new URLSearchParams({ code: "x", state, iss: issuer.issuer })}`,
    )
    expect(back.headers.get("location")).toBe("/sign-in?error=unavailable")
    expect(started.status).toBe(200)
    expect(await browser.me()).toBe(200)
  })
})
