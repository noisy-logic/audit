/**
 * The component inside the real server against the example service (`example/service.ts`), run
 * in this process behind a switch that can make it slow, broken or silent. Then a service that
 * already existed, with its own field names. Everything goes through the app's HTTP API.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { buildComponent } from "@audit/component-sdk/build"
import { Browser, freePort, switchProvider } from "@audit/server/test/auth-helpers.ts"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { createHmac, randomBytes } from "node:crypto"
import { join } from "node:path"
import { createService, type Person as TheirPerson, totpAt } from "../example/service.ts"
import { answerSignature, type ContractPath, requestSignature } from "../src/provider.ts"

setDefaultTimeout(60_000)

const SECRET = randomBytes(32).toString("hex")
const THEIRS = "their-password-1"
const TOTP_SECRET = "JBSWY3DPEHPK3PXP"
/** The component's time limit per call, shortened so a slow service fails fast. */
const AUTH_MS = 2_000

type Mode = "normal" | "slow" | "broken" | "huge" | "unsigned" | "error" | Impostor
/** Something that answers in the service's place by status alone: a proxy, a firewall. */
type Impostor = 401 | 403 | 404 | 410 | 423

let db: TestDatabase
let running: RunningServer
let origin = ""
let owner: Person
let member: Person
let ended: Person
let twoStep: Person
let mover: Person
let ownerBrowser: Browser
let ownerPassword = PASSWORD

const hash = Bun.password.hashSync(THEIRS)
const people: Array<TheirPerson> = []
const service = createService({ secret: SECRET, people })
let mode: Mode = "normal"
/** Changes the service's answers (as JSON text), signed again as the service would. */
let rewrite: ((answer: string) => string) | null = null
/** The last request the app made to /check, as it went over the wire. */
let lastCheck: { headers: Headers; body: string } | null = null

const theirs = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    if (request.url.endsWith("/check")) {
      lastCheck = { headers: new Headers(request.headers), body: await request.clone().text() }
    }
    if (rewrite !== null) {
      const requestId = request.headers.get("audit-request-id") ?? ""
      const json = rewrite(await (await service.fetch(request)).text())
      return new Response(json, {
        headers: {
          "content-type": "application/json",
          "audit-signature": answerSignature(SECRET, requestId, json),
        },
      })
    }
    switch (mode) {
      case "slow":
        // A real delay: what is tested is the server's own clock running out on the service.
        await Bun.sleep(AUTH_MS + 1_000)
        return service.fetch(request)
      case "broken":
        return new Response('{"status": "ok", "id":', {
          headers: { "content-type": "application/json" },
        })
      case "huge":
        return new Response(`{"pad":"${"x".repeat(2 * 1024 * 1024)}"}`)
      case "error":
        return new Response("Internal error", { status: 500 })
      case "unsigned": {
        // Whoever answers in its place: a yes without the service's signature.
        const answer = await service.fetch(request)
        return new Response(await answer.text(), { status: answer.status })
      }
      case "normal":
        return service.fetch(request)
      default:
        return new Response("Not here", { status: mode })
    }
  },
})
const theirUrl = `http://127.0.0.1:${theirs.port}/audit`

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
      // The service listens on the loopback address.
      authAllowPrivateUrls: true,
    },
    { gracefulStopMs: 500, componentLimits: { authMs: AUTH_MS } },
  )
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mo Member", "member")
  ended = await addPerson(db, owner, "Eve Ended", "member")
  twoStep = await addPerson(db, owner, "Tia Totp", "member")
  mover = await addPerson(db, owner, "Max Mover", "member")
  for (const [index, person] of [owner, member, ended, twoStep, mover].entries()) {
    people.push({
      id: `u-${index + 1}`,
      email: person.email,
      name: person.email,
      passwordHash: hash,
      active: true,
      ...(person === twoStep ? { totpSecret: TOTP_SECRET } : {}),
    })
  }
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
  await theirs.stop(true)
  await running?.stop()
  await db?.drop()
})

const confirm = () => ownerBrowser.proof("auth.settings", { password: ownerPassword })

const settings = (extra: Record<string, unknown> = {}) => ({
  baseUrl: theirUrl,
  secret: SECRET,
  secondStep: true,
  sessionCheck: true,
  signOut: true,
  ...extra,
})

const check = async () =>
  (
    await ownerBrowser.json<{
      ok: boolean
      checks: Array<{ ok: boolean; message: { en: string } }>
    }>("POST", "/api/auth/providers/auth-password-api/check")
  ).body

/** Makes the app ask the service about every session at the next request. */
const dueForRevalidation = () =>
  db.superuser`update auth_sessions set revalidate_after = now() - interval '1 second' where revoked_at is null`

const theirPerson = (person: Person) =>
  people.find((candidate) => candidate.email === person.email)!

const userOf = async (browser: Browser) =>
  (await browser.json<{ userId: string }>("GET", "/api/me")).body.userId

/** Sends a request to the service as the app would, with the given signature parts. */
const sendToService = (
  body: object,
  parts: { secret?: string; timestamp?: number; requestId?: string; path?: ContractPath } = {},
) => {
  const json = JSON.stringify(body)
  const timestamp = String(parts.timestamp ?? Math.floor(Date.now() / 1000))
  const requestId = parts.requestId ?? randomBytes(16).toString("hex")
  const path = parts.path ?? "/check"
  return fetch(`${theirUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "audit-timestamp": timestamp,
      "audit-request-id": requestId,
      "audit-signature": requestSignature(parts.secret ?? SECRET, timestamp, requestId, path, json),
    },
    body: json,
  })
}

/** The service's answer to a correctly signed request. */
const ask = async (path: ContractPath, body: object) =>
  (await (await sendToService(body, { path })).json()) as { status: string; challenge?: string }

describe("the example service", () => {
  test("the connection test names a wrong secret, then passes", async () => {
    const saved = await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/auth-password-api/settings",
      { settings: settings({ secret: randomBytes(32).toString("hex") }) },
      await confirm(),
    )
    expect(saved.status).toBe(200)
    const wrong = await check()
    expect(wrong.ok).toBe(false)
    expect(wrong.checks[0]?.message.en).toContain("shared secret differs")

    await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/auth-password-api/settings",
      { settings: settings() },
      await confirm(),
    )
    const passing = await check()
    expect(passing.checks.map((step) => step.ok)).toEqual([true, true, true])
    expect(passing.ok).toBe(true)
  })

  test("the owner switches; a wrong password and an unknown person get the same refusal", async () => {
    const switched = await switchProvider(ownerBrowser, "auth-password-api", {
      settings: settings(),
      linkByEmail: true,
      test: { _tag: "Credentials", email: owner.email, password: THEIRS },
      confirm,
    })
    expect(switched.tested.status).toBe(200)
    expect(switched.activated.status).toBe(204)
    ownerPassword = THEIRS
    ownerBrowser = new Browser(origin)
    expect((await ownerBrowser.signIn(owner.email, THEIRS)).status).toBe(200)

    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    expect(await browser.me()).toBe(200)
    // The old password is the service's business no longer.
    expect((await new Browser(origin).signIn(member.email, PASSWORD)).status).toBe(401)

    const wrong = await new Browser(origin).signIn(member.email, "not-it")
    const unknown = await new Browser(origin).signIn("nobody@example.test", THEIRS)
    expect(wrong.status).toBe(401)
    expect(unknown).toEqual(wrong)
  })

  test("an account ended there is out at the next check and cannot sign in", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(ended.email, THEIRS)).status).toBe(200)
    theirPerson(ended).active = false
    await dueForRevalidation()
    expect(await browser.me()).toBe(401)
    expect((await new Browser(origin).signIn(ended.email, THEIRS)).status).toBe(401)
  })

  test("a second step there is asked here and counts as a second factor", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(twoStep.email, THEIRS)).body).toEqual({
      _tag: "SecondFactor",
      methods: ["totp"],
    })
    const wrong = await browser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: "000000",
    })
    expect(wrong.status).toBe(401)
    const right = await browser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: totpAt(TOTP_SECRET, Math.floor(Date.now() / 30_000)),
    })
    expect(right.status).toBe(200)
    const [row] =
      await db.superuser`select mfa_at from auth_sessions where user_id = ${twoStep.userId} and revoked_at is null`
    expect(row.mfa_at).not.toBeNull()

    // Confirming it is them: a second step confirms only the person the service names in it.
    expect(await browser.proof("auth.settings", { password: THEIRS })).toHaveProperty(
      "reauth-proof",
    )
    // A service that checked someone else's password: its second step names that person.
    rewrite = (answer) => answer.replace(/"id":"u-\d+"/, '"id":"u-someone-else"')
    try {
      expect(await browser.proof("auth.settings", { password: THEIRS })).toEqual({})
    } finally {
      rewrite = null
    }
  })

  test("a status that is not text signs nobody in", async () => {
    for (const [name, change] of [
      ["status false", (answer: string) => answer.replace('"status":"ok"', '"status":false')],
      ["status 0", (answer: string) => answer.replace('"status":"ok"', '"status":0')],
      ["status null", (answer: string) => answer.replace('"status":"ok"', '"status":null')],
    ] as const) {
      rewrite = change
      try {
        const answer = await new Browser(origin).signIn(member.email, THEIRS)
        expect({ name, status: answer.status }).toEqual({ name, status: 503 })
      } finally {
        rewrite = null
      }
    }
    // No status at all, with an id, is still a yes.
    rewrite = (answer) => answer.replace('"status":"ok",', "")
    try {
      expect((await new Browser(origin).signIn(member.email, THEIRS)).status).toBe(200)
    } finally {
      rewrite = null
    }
  })

  test("a numeric id too large to keep exactly signs nobody in", async () => {
    const memberId = theirPerson(member).id
    // 2^53 + 1: JSON.parse reads it as 2^53, which a neighbouring id would be too.
    rewrite = (answer) => answer.replace(`"id":"${memberId}"`, '"id":9007199254740993')
    try {
      expect((await new Browser(origin).signIn(member.email, THEIRS)).status).toBe(503)
      expect(
        await db.superuser`select subject from identity_links where provider = 'auth-password-api' and subject like '9007%'`,
      ).toEqual([])
    } finally {
      rewrite = null
    }
  })

  test("sessions are checked there; signing out here ends the one there", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, THEIRS)).status).toBe(200)
    const before = service.sessions.size
    await dueForRevalidation()
    expect(await browser.me()).toBe(200)
    expect((await browser.send("POST", "/api/auth/sign-out")).ok).toBe(true)
    expect(service.sessions.size).toBe(before - 1)
    expect(await browser.me()).toBe(401)
  })

  test("a new address there with the same id is the same person, who still confirms", async () => {
    const before = new Browser(origin)
    expect((await before.signIn(mover.email, THEIRS)).status).toBe(200)
    const userId = await userOf(before)
    theirPerson(mover).email = "max.moved@example.test"

    const after = new Browser(origin)
    expect((await after.signIn("max.moved@example.test", THEIRS)).status).toBe(200)
    expect(await userOf(after)).toBe(userId)
    // Confirming asks the service by id: the app still knows the old address.
    expect(await after.proof("auth.settings", { password: THEIRS })).toHaveProperty("reauth-proof")
    expect(await after.proof("auth.settings", { password: "not-it" })).toEqual({})
  })

  test("a wrong, old or replayed signature is refused by the service", async () => {
    const body = { email: member.email, password: THEIRS }
    const right = await sendToService(body)
    expect(right.status).toBe(200)
    expect(((await right.json()) as { status: string }).status).toBe("ok")

    const refusals = [
      await sendToService(body, { secret: randomBytes(32).toString("hex") }),
      await sendToService(body, { timestamp: Math.floor(Date.now() / 1000) - 600 }),
    ]
    // What the app sent last, sent again as it was.
    expect((await new Browser(origin).signIn(member.email, THEIRS)).status).toBe(200)
    const copied = lastCheck!
    refusals.push(
      await fetch(`${theirUrl}/check`, {
        method: "POST",
        headers: copied.headers,
        body: copied.body,
      }),
    )
    for (const refused of refusals) {
      expect(refused.status).toBe(401)
      expect(await refused.json()).toEqual({ error: "signature" })
    }
  })

  test("its own limits: a challenge ends after five wrong codes, and each code works once", async () => {
    const email = "codes@example.test"
    people.push({
      id: "u-codes",
      email,
      name: email,
      passwordHash: hash,
      active: true,
      totpSecret: TOTP_SECRET,
    })
    const challenge = async () => (await ask("/check", { email, password: THEIRS })).challenge!
    const code = () => totpAt(TOTP_SECRET, Math.floor(Date.now() / 30_000))

    const guessed = await challenge()
    for (let i = 0; i < 5; i++) {
      expect(
        (await ask("/second-step", { challenge: guessed, method: "totp", code: "000000" })).status,
      ).toBe("invalid")
    }
    expect(
      (await ask("/second-step", { challenge: guessed, method: "totp", code: code() })).status,
    ).toBe("invalid")

    const right = code()
    expect(
      (await ask("/second-step", { challenge: await challenge(), method: "totp", code: right }))
        .status,
    ).toBe("ok")
    expect(
      (await ask("/second-step", { challenge: await challenge(), method: "totp", code: right }))
        .status,
    ).toBe("invalid")
  })

  test("a slow, broken, oversized, unsigned or failing answer is unavailable, never a refusal", async () => {
    const signedIn = new Browser(origin)
    expect((await signedIn.signIn(member.email, THEIRS)).status).toBe(200)
    try {
      for (const next of ["slow", "broken", "huge", "unsigned", "error"] as const) {
        mode = next
        const answer = await new Browser(origin).signIn(member.email, THEIRS)
        expect({ mode: next, status: answer.status }).toEqual({ mode: next, status: 503 })
      }
      // Sessions run on meanwhile; only one that must be checked waits for the service.
      expect(await signedIn.me()).toBe(200)
      await dueForRevalidation()
      expect(await signedIn.me()).toBe(503)
    } finally {
      mode = "normal"
    }
    expect(await signedIn.me()).toBe(200)
  })

  test("a proxy or firewall in the service's place signs nobody out and locks nobody out", async () => {
    const signedIn = new Browser(origin)
    expect((await signedIn.signIn(member.email, THEIRS)).status).toBe(200)
    const failures = async () =>
      (
        await db.superuser`select count(*)::int as n from trail_events
          where action = 'auth.sign_in_failed' and meta->'details'->>'email' = ${member.email}`
      )[0].n as number
    const failedBefore = await failures()
    try {
      for (const status of [401, 403, 404, 410, 423] as const) {
        mode = status
        const answer = await new Browser(origin).signIn(member.email, THEIRS)
        expect({ status, answer: answer.status }).toEqual({ status, answer: 503 })
        await dueForRevalidation()
        expect({ status, session: await signedIn.me() }).toEqual({ status, session: 503 })
      }
    } finally {
      mode = "normal"
    }
    expect(await failures()).toBe(failedBefore)
    await dueForRevalidation()
    expect(await signedIn.me()).toBe(200)
  })
})

describe("a service that already existed", () => {
  /** Its own names: `{ mail, pass }` in, `{ result, mail, user: { uuid, verified } }` out. */
  const legacySecret = randomBytes(32).toString("hex")
  const legacy = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const raw = await request.text()
      const path = new URL(request.url).pathname as "/check" | "/session"
      const requestId = request.headers.get("audit-request-id") ?? ""
      const expected = requestSignature(
        legacySecret,
        request.headers.get("audit-timestamp") ?? "",
        requestId,
        path,
        raw,
      )
      if (request.headers.get("audit-signature") !== expected) {
        return Response.json({ error: "signature" }, { status: 401 })
      }
      const body = JSON.parse(raw) as Record<string, unknown>
      const known = [owner, member].find((person) => person.email === body.mail)
      let answer: object
      if (path === "/session") {
        const user = body.user
        const uuid = typeof user === "object" && user !== null && "uuid" in user ? user.uuid : null
        answer = { result: uuid === "legacy-member" ? "active" : "ended" }
      } else if (known === undefined || body.pass !== "legacy-password") {
        // A refusal by status, signed like every answer.
        return new Response(null, {
          status: 403,
          headers: { "audit-signature": answerSignature(legacySecret, requestId, "") },
        })
      } else {
        answer = {
          result: "ok",
          mail: known.email,
          user: { uuid: known === owner ? "legacy-owner" : "legacy-member", verified: true },
        }
      }
      const json = JSON.stringify(answer)
      return new Response(json, {
        headers: { "audit-signature": answerSignature(legacySecret, requestId, json) },
      })
    },
  })
  afterAll(() => legacy.stop(true))

  test("mapped field names sign people in; its server down answers 503, never 401", async () => {
    const switched = await switchProvider(ownerBrowser, "auth-password-api", {
      settings: {
        baseUrl: `http://127.0.0.1:${legacy.port}`,
        secret: legacySecret,
        sessionCheck: true,
        fields: [
          "email=mail",
          "password=pass",
          "id=user.uuid",
          "emailVerified=user.verified",
          "status=result",
        ],
      },
      linkByEmail: true,
      test: { _tag: "Credentials", email: owner.email, password: "legacy-password" },
      confirm,
    })
    expect(switched.tested.status).toBe(200)
    expect(switched.activated.status).toBe(204)
    ownerPassword = "legacy-password"

    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, "legacy-password")).status).toBe(200)
    await dueForRevalidation()
    expect(await browser.me()).toBe(200)
    expect((await new Browser(origin).signIn(member.email, THEIRS)).status).toBe(401)
    const [link] =
      await db.superuser`select subject from identity_links where user_id = ${member.userId} and provider = 'auth-password-api' and issuer = ${`http://127.0.0.1:${legacy.port}`}`
    expect(link.subject).toBe("legacy-member")

    await legacy.stop(true)
    expect((await new Browser(origin).signIn(member.email, "legacy-password")).status).toBe(503)
    expect(await browser.me()).toBe(200)
    await dueForRevalidation()
    expect(await browser.me()).toBe(503)
  })
})

// The example computes the same signature as the component, in its own few lines.
test("the example's signature is the contract's", () => {
  const expected = requestSignature("s".repeat(32), "1", "a".repeat(32), "/check", "{}")
  expect(expected).toBe(
    `v1=${createHmac("sha256", "s".repeat(32))
      .update(`1\n${"a".repeat(32)}\n/check\n{}`)
      .digest("hex")}`,
  )
})
