/**
 * A sign-in provider as a component (`phase: "boot"`, `host.auth.provider`), through the real
 * server: its settings with a sealed secret and the owner's connection test, a switch to it and
 * sign-in through it, what the lifecycle refuses while it signs people in, updates at restart,
 * and sign-in and recovery when it is not loaded (`COMPONENTS=false`, or failing to start).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { issueRecoveryLink } from "@audit/application/auth/account"
import { endAllSessions } from "@audit/application/auth/switching"
import { buildComponent } from "@audit/component-sdk/build"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import {
  addPerson,
  PASSWORD,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type RunningServer, startServer } from "../src/main.ts"
import { Browser, freePort, switchProvider } from "./auth-helpers.ts"

const GATEKEEPER_DIR = join(import.meta.dir, "fixtures/components/gatekeeper")
const ISSUER = "https://gate.example"
const KEY = "open sesame"
const GATE_PASSWORD = "the-gate-password"

let db: TestDatabase
let running: RunningServer
let origin = ""
let owner: Person
let member: Person
let guessed: Person
let ownerBrowser: Browser

const start = async (overrides: Record<string, unknown> = {}) => {
  const port = freePort()
  const url = `http://localhost:${port}`
  const server = await startServer(
    {
      ...db.config,
      port,
      url: new URL(url),
      trustProxy: true,
      trustProxyHops: 1,
      componentUploads: true,
      ...overrides,
    },
    { gracefulStopMs: 500 },
  )
  await server.componentsStarted
  return { server, url }
}

const restart = async (overrides: Record<string, unknown> = {}) => {
  await running.stop()
  const started = await start(overrides)
  running = started.server
  origin = started.url
}

/** Builds the gatekeeper (or a variant of it) into `outDir`; returns the zip's path. */
const buildGatekeeper = async (
  outDir: string,
  variant: { readonly manifest?: Record<string, unknown>; readonly label?: string } = {},
) => {
  const dir = await mkdtemp(join(tmpdir(), "audit-gatekeeper-"))
  await cp(GATEKEEPER_DIR, dir, { recursive: true })
  const manifest = JSON.parse(await readFile(join(dir, "audit-component.json"), "utf8")) as object
  await writeFile(
    join(dir, "audit-component.json"),
    JSON.stringify({ ...manifest, ...variant.manifest }),
  )
  if (variant.label !== undefined) {
    const source = await readFile(join(dir, "src/server.ts"), "utf8")
    await writeFile(
      join(dir, "src/server.ts"),
      source.replace(
        'const LABEL = "Gatekeeper"',
        `const LABEL = ${JSON.stringify(variant.label)}`,
      ),
    )
  }
  return (await buildComponent({ dir, outDir })).file
}

const signedIn = async (email: string, password: string, at = origin) => {
  const browser = new Browser(at)
  expect((await browser.signIn(email, password)).status).toBe(200)
  return browser
}

const settings = (key = KEY) => ({
  issuer: ISSUER,
  accounts: [
    `owner-at-gate ${owner.email} ${GATE_PASSWORD}`,
    `member-at-gate ${member.email} ${GATE_PASSWORD} 424242`,
    `guessed-at-gate ${guessed.email} ${GATE_PASSWORD} 135790`,
  ],
  key,
})

const install = async (file: string) =>
  ownerBrowser.json(
    "POST",
    "/api/admin/components/install",
    { file: file.slice(file.lastIndexOf("/") + 1) },
    await ownerBrowser.proof("components.manage", { password: currentPassword }),
  )

/** The owner's password wherever they sign in right now. */
let currentPassword = PASSWORD

const overview = async () =>
  (
    await ownerBrowser.json<{
      providers: ReadonlyArray<{
        id: string
        label: unknown
        fields: ReadonlyArray<{ name: string; help?: unknown }>
        settings: Record<string, unknown>
        secretsSet: ReadonlyArray<string>
        capabilities: ReadonlyArray<string>
      }>
    }>("GET", "/api/auth/providers")
  ).body.providers.find((provider) => provider.id === "gatekeeper")

beforeAll(async () => {
  db = await makeTestDatabase()
  const started = await start()
  running = started.server
  origin = started.url
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia Member", "member")
  guessed = await addPerson(db, owner, "Gus Guessed", "member")
  ownerBrowser = await signedIn(owner.email, PASSWORD)
  const installed = await install(await buildGatekeeper(db.config.componentsDir))
  expect(installed.status).toBe(200)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("a provider component", () => {
  test("lists its fields with their help; a secret is stored sealed and never sent back", async () => {
    const listed = await overview()
    expect(listed?.label).toEqual({ en: "Gatekeeper", es: "Portero", "pt-BR": "Porteiro" })
    expect(listed?.fields.find((field) => field.name === "issuer")?.help).toMatchObject({
      es: "Dónde está la puerta.",
    })
    expect(listed?.capabilities).toContain("connection_test")

    const proof = await ownerBrowser.proof("auth.settings", { password: currentPassword })
    const saved = await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/gatekeeper/settings",
      { settings: settings() },
      proof,
    )
    expect(saved.status).toBe(200)
    const after = await overview()
    expect(after?.settings).not.toHaveProperty("key")
    expect(after?.secretsSet).toEqual(["key"])
    const [row] =
      await db.superuser`select settings::text as text from auth_provider_settings where provider = 'gatekeeper'`
    expect(row.text).not.toContain(KEY)
    expect(row.text).toContain("$sealed")
    const entries =
      await db.superuser`select meta::text as text from trail_events where action = 'auth.provider_settings_updated'`
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) expect(entry.text).not.toContain(KEY)

    // Saving without the secret keeps it: the draft's digest does not move.
    const again = await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/gatekeeper/settings",
      { settings: { ...settings(), key: "" } },
      await ownerBrowser.proof("auth.settings", { password: currentPassword }),
    )
    expect((again.body as { digest: string }).digest).toBe(
      (saved.body as { digest: string }).digest,
    )

    // Another address keeps no secret: it would go to a server it was never meant for.
    const moved = await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/gatekeeper/settings",
      { settings: { ...settings(), issuer: "https://elsewhere.example", key: "" } },
      await ownerBrowser.proof("auth.settings", { password: currentPassword }),
    )
    expect(moved.status).toBe(422)
    expect(JSON.stringify(moved.body)).toContain("key")
    expect((await overview())?.settings).toMatchObject({ issuer: ISSUER })
  })

  test("the connection test tells the owner what is wrong, and nobody else", async () => {
    await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/gatekeeper/settings",
      { settings: settings("a wrong key") },
      await ownerBrowser.proof("auth.settings", { password: currentPassword }),
    )
    const failing = await ownerBrowser.json("POST", "/api/auth/providers/gatekeeper/check")
    expect(failing.body).toEqual({
      provider: "gatekeeper",
      ok: false,
      checks: [{ name: "Key", ok: false, message: "The key does not open the gate" }],
    })
    const memberBrowser = await signedIn(member.email, PASSWORD)
    expect((await memberBrowser.send("POST", "/api/auth/providers/gatekeeper/check")).status).toBe(
      403,
    )

    await ownerBrowser.json(
      "PUT",
      "/api/auth/providers/gatekeeper/settings",
      { settings: settings() },
      await ownerBrowser.proof("auth.settings", { password: currentPassword }),
    )
    expect(
      (await ownerBrowser.json("POST", "/api/auth/providers/gatekeeper/check")).body,
    ).toMatchObject({ ok: true })
  })

  test("signs people in once the owner switched to it, second step and all", async () => {
    const switched = await switchProvider(ownerBrowser, "gatekeeper", {
      settings: settings(),
      linkByEmail: true,
      test: { _tag: "Credentials", email: owner.email, password: GATE_PASSWORD },
      confirm: () => ownerBrowser.proof("auth.settings", { password: currentPassword }),
    })
    expect(switched.tested.status).toBe(200)
    expect(switched.activated.status).toBe(204)
    // The digest covers the secret: whoever reads the trail could test guesses of it offline.
    const entries = await db.superuser`select meta::text as text from trail_events
      where action in ('auth.provider_settings_updated', 'auth.provider_switched')`
    expect(entries.map((entry: { text: string }) => entry.text)).toContainEqual(
      expect.stringContaining("gatekeeper"),
    )
    for (const entry of entries) expect(entry.text).not.toMatch(/[0-9a-f]{64}/)
    currentPassword = GATE_PASSWORD
    ownerBrowser = await signedIn(owner.email, GATE_PASSWORD)
    expect(await ownerBrowser.me()).toBe(200)
    // The old password proves nothing any more.
    expect((await new Browser(origin).signIn(owner.email, PASSWORD)).status).toBe(401)

    const memberBrowser = new Browser(origin)
    const first = await memberBrowser.signIn(member.email, GATE_PASSWORD)
    expect(first.body).toEqual({ _tag: "SecondFactor", methods: ["totp"] })
    // The provider's state is with the browser only sealed.
    const step = memberBrowser.cookies.get("audit_auth_step") ?? ""
    expect(step).not.toBe("")
    expect(step).not.toContain("member-at-gate")
    const wrong = await memberBrowser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: "000000",
    })
    expect(wrong.status).toBe(401)
    const second = await memberBrowser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: "424242",
    })
    expect(second.status).toBe(200)
    expect(memberBrowser.cookies.has("audit_auth_step")).toBe(false)
    // Another browser holding no step gets nowhere with the code alone.
    const stranger = await new Browser(origin).json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: "424242",
    })
    expect(stranger.status).toBe(401)

    // The provider's session reference is kept sealed.
    const refs =
      await db.superuser`select provider_session_ref as ref from auth_sessions where provider = 'gatekeeper' and revoked_at is null`
    expect(refs.length).toBeGreaterThan(0)
    for (const { ref } of refs) expect(String(ref)).not.toContain("gate-session")
  })

  test("wrong codes lock the account, from whatever address, and a new password step keeps the count", async () => {
    const first = new Browser(origin)
    expect((await first.signIn(guessed.email, GATE_PASSWORD)).body).toMatchObject({
      _tag: "SecondFactor",
    })
    const step = first.cookies.get("audit_auth_step")!
    const guess = (code: string) => {
      // Each guess from another network, with the same step.
      const browser = new Browser(origin)
      browser.cookies.set("audit_auth_step", step)
      return browser.json("POST", "/api/auth/sign-in/second-factor", { method: "totp", code })
    }
    for (let i = 0; i < 5; i++) expect((await guess(String(100000 + i))).status).toBe(401)
    expect((await guess("135790")).status).toBe(429)
    // A new password step, from yet another address, neither resets the count nor gets through.
    const again = new Browser(origin)
    expect((await again.signIn(guessed.email, GATE_PASSWORD)).status).toBe(429)
    // Each wrong code names the account in the audit trail.
    const [entries] = await db.superuser`
      select count(*)::int as n from trail_events
      where action = 'auth.sign_in_failed' and meta->'details'->>'email' = ${guessed.email}`
    expect(entries.n).toBeGreaterThanOrEqual(5)
  })

  test("a second step begun before every session ended is over with them", async () => {
    const browser = new Browser(origin)
    expect((await browser.signIn(member.email, GATE_PASSWORD)).body).toMatchObject({
      _tag: "SecondFactor",
    })
    await runAs(db, system)(endAllSessions.execute({ reason: "test" }))
    const late = await browser.json("POST", "/api/auth/sign-in/second-factor", {
      method: "totp",
      code: "424242",
    })
    expect(late.status).toBe(401)
    expect(await browser.me()).toBe(401)
    ownerBrowser = await signedIn(owner.email, GATE_PASSWORD)
  })

  test("signing people in, it cannot be disabled, uninstalled or purged", async () => {
    const proof = () => ownerBrowser.proof("components.manage", { password: currentPassword })
    for (const change of ["disable", "uninstall"]) {
      const refused = await ownerBrowser.json(
        "POST",
        `/api/admin/components/gatekeeper/${change}`,
        undefined,
        await proof(),
      )
      expect(refused.status).toBe(422)
      expect(JSON.stringify(refused.body)).toContain("switch to another sign-in provider")
    }
    const purge = await ownerBrowser.json(
      "POST",
      "/api/admin/components/gatekeeper/purge",
      { confirm: "gatekeeper" },
      await proof(),
    )
    expect(purge.status).toBe(422)
    expect((await new Browser(origin).signIn(owner.email, GATE_PASSWORD)).status).toBe(200)
  })

  test("an upload can never take the place of the bundled provider", async () => {
    const outside = await mkdtemp(join(tmpdir(), "audit-upload-"))
    for (const [manifest, refusal] of [
      [{ version: "9.0.0" }, /loads before sign-in/],
      [
        { version: "9.0.0", phase: "ready", contributes: {} },
        /is reserved for a component bundled/,
      ],
    ] as const) {
      const zip = await buildGatekeeper(outside, { manifest })
      const form = new FormData()
      form.set("file", new File([await Bun.file(zip).bytes()], "package.zip"))
      const response = await fetch(`${origin}/api/admin/components/upload`, {
        method: "POST",
        headers: {
          ...ownerBrowser.headers(),
          ...(await ownerBrowser.proof("components.manage", { password: currentPassword })),
        },
        body: form,
      })
      expect(response.status).toBe(422)
      expect(await response.text()).toMatch(refusal)
    }
    expect((await overview())?.label).toMatchObject({ en: "Gatekeeper" })
  })

  test("an update is stored at once and takes effect at the next start", async () => {
    const file = await buildGatekeeper(db.config.componentsDir, {
      manifest: { version: "1.1.0" },
      label: "Gatekeeper 1.1",
    })
    const updated = await install(file)
    expect(updated.status).toBe(200)
    expect((updated.body as { version: string }).version).toBe("1.1.0")
    // Still the running version until a restart.
    expect((await overview())?.label).toMatchObject({ en: "Gatekeeper" })
    expect((await new Browser(origin).signIn(owner.email, GATE_PASSWORD)).status).toBe(200)

    await restart()
    ownerBrowser = await signedIn(owner.email, GATE_PASSWORD)
    expect((await overview())?.label).toMatchObject({ en: "Gatekeeper 1.1" })
  })
})

describe("when the provider is not loaded", () => {
  test("with COMPONENTS=false sign-in answers unavailable, and sessions keep working", async () => {
    const before = await signedIn(owner.email, GATE_PASSWORD)
    await restart({ components: false })
    const browser = new Browser(origin)
    expect((await browser.json("GET", "/api/auth/provider")).body).toMatchObject({
      provider: "gatekeeper",
      status: "unavailable",
    })
    expect((await browser.signIn(owner.email, GATE_PASSWORD)).status).toBe(503)
    const kept = new Browser(origin)
    kept.cookies.set("audit_session", before.cookies.get("audit_session")!)
    Object.assign(kept, { ip: before.ip })
    expect(await kept.me()).toBe(200)
  })

  test("failing to start, sign-in answers unavailable; recovery switches back to built-in", async () => {
    process.env.GATEKEEPER_FAIL = "1"
    try {
      await restart()
      expect((await new Browser(origin).signIn(owner.email, GATE_PASSWORD)).status).toBe(503)
      const [component] =
        await db.superuser`select status, last_error from components where id = 'gatekeeper'`
      expect(component).toMatchObject({ status: "failed" })
      expect(String(component.last_error)).toContain("did not come to work")

      // Recovery: the server in recovery mode, the owner's one-time link, a switch to built-in.
      await restart({ authRecovery: true })
      const rescued = new Browser(origin)
      const link = new URL((await runAs(db, system)(issueRecoveryLink(owner.userId))).url)
      expect((await rescued.send("POST", link.pathname)).status).toBe(302)
      const newPassword = "a password chosen in recovery"
      const back = await switchProvider(rescued, "builtin", {
        test: { _tag: "NewPassword", password: newPassword },
        confirm: () => rescued.proof("auth.settings"),
      })
      expect(back.activated.status).toBe(204)

      await restart()
      expect((await new Browser(origin).signIn(owner.email, newPassword)).status).toBe(200)
      expect((await new Browser(origin).signIn(owner.email, GATE_PASSWORD)).status).toBe(401)
    } finally {
      delete process.env.GATEKEEPER_FAIL
    }
  })
})
