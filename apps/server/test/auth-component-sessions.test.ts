/**
 * Every act that ends sessions, under a provider component whose sessions carry a reference of
 * its own (sealed by the host): signing out everywhere else, removing your own link, a promotion
 * that ends a proposed link, an admin's revoke, deactivation, a switch of provider, and the
 * owner's recovery.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { issueRecoveryLink } from "@audit/application/auth/account"
import { linkIdentity } from "@audit/application/auth/links"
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
import { join } from "node:path"
import { type RunningServer, startServer } from "../src/main.ts"
import { Browser, freePort, switchProvider } from "./auth-helpers.ts"

const GATEKEEPER_DIR = join(import.meta.dir, "fixtures/components/gatekeeper")
const ISSUER = "https://gate.example"
const GATE_PASSWORD = "the-gate-password"

let db: TestDatabase
let running: RunningServer
let origin = ""
let owner: Person
const people: Record<string, Person> = {}
let ownerBrowser: Browser

const start = async (overrides: Record<string, unknown> = {}) => {
  const port = freePort()
  origin = `http://localhost:${port}`
  running = await startServer(
    { ...db.config, port, url: new URL(origin), trustProxy: true, trustProxyHops: 1, ...overrides },
    { gracefulStopMs: 500 },
  )
  await running.componentsStarted
}

const restart = async (overrides: Record<string, unknown> = {}) => {
  await running.stop()
  await start(overrides)
}

const settings = () => ({
  issuer: ISSUER,
  accounts: [
    `gate-owner ${owner.email} ${GATE_PASSWORD}`,
    ...Object.entries(people).map(
      ([key, person]) => `gate-${key} ${person.email} ${GATE_PASSWORD}`,
    ),
    `gate-planted planted@example.test ${GATE_PASSWORD}`,
  ],
  key: "open sesame",
})

const signedIn = async (email: string, password = GATE_PASSWORD) => {
  const browser = new Browser(origin)
  expect((await browser.signIn(email, password)).status).toBe(200)
  return browser
}

const ownerProof = (action: string) => ownerBrowser.proof(action, { password: GATE_PASSWORD })

const toGatekeeper = async () => {
  const switched = await switchProvider(ownerBrowser, "gatekeeper", {
    settings: settings(),
    linkByEmail: true,
    test: { _tag: "Credentials", email: owner.email, password: GATE_PASSWORD },
    confirm: () => ownerBrowser.proof("auth.settings", { password: currentPassword }),
  })
  expect(switched.activated.status).toBe(204)
  currentPassword = GATE_PASSWORD
  ownerBrowser = await signedIn(owner.email)
}

let currentPassword = PASSWORD

beforeAll(async () => {
  db = await makeTestDatabase()
  await start()
  owner = await setupWorkspace(db)
  for (const [key, name, role] of [
    ["mia", "Mia Many", "member"],
    ["lou", "Lou Link", "member"],
    ["otto", "Otto Promoted", "member"],
    ["ada", "Ada Admin", "admin"],
    ["rex", "Rex Revoked", "member"],
    ["dan", "Dan Deactivated", "member"],
    ["sue", "Sue Switched", "member"],
  ] as const) {
    people[key] = await addPerson(db, owner, name, role)
  }
  ownerBrowser = await signedIn(owner.email, PASSWORD)
  const { file } = await buildComponent({ dir: GATEKEEPER_DIR, outDir: db.config.componentsDir })
  const installed = await ownerBrowser.json(
    "POST",
    "/api/admin/components/install",
    { file: file.slice(file.lastIndexOf("/") + 1) },
    await ownerBrowser.proof("components.manage", { password: PASSWORD }),
  )
  expect(installed.status).toBe(200)
  await toGatekeeper()
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

describe("sessions of a provider component end", () => {
  test("signing out everywhere else", async () => {
    const here = await signedIn(people.mia!.email)
    const elsewhere = await signedIn(people.mia!.email)
    const answer = await here.send("POST", "/api/auth/sessions/revoke-others")
    expect(answer.status).toBeLessThan(300)
    expect(await elsewhere.me()).toBe(401)
    expect(await here.me()).toBe(200)
  })

  test("removing your own link", async () => {
    const lou = await signedIn(people.lou!.email)
    const links = await lou.json<Array<{ id: string; provider: string }>>(
      "GET",
      "/api/auth/identities",
    )
    const gate = links.body.find((link) => link.provider === "gatekeeper")!
    expect((await lou.send("DELETE", `/api/auth/identities/${gate.id}`)).status).toBe(204)
    expect(await lou.me()).toBe(401)
    const [left] =
      await db.superuser`select count(*)::int as n from identity_links where id = ${gate.id}`
    expect(left.n).toBe(0)
  })

  test("a promotion that ends a link an admin made", async () => {
    const otto = people.otto!
    await runAs(
      db,
      people.ada!.actor,
    )(
      linkIdentity.execute({
        userId: otto.userId,
        link: { provider: "gatekeeper", issuer: ISSUER, subject: "gate-planted" },
        proof: undefined,
      }),
    )
    await db.superuser`update identity_links set confirmed_at = now(), confirmed_by = 'person' where subject = 'gate-planted'`
    const planted = await signedIn("planted@example.test")
    expect(
      (
        await ownerBrowser.send(
          "POST",
          "/api/members/role",
          { userId: otto.userId, role: "admin" },
          await ownerProof("roles.manage"),
        )
      ).status,
    ).toBe(204)
    expect(await planted.me()).toBe(401)
    const [left] =
      await db.superuser`select count(*)::int as n from identity_links where subject = 'gate-planted'`
    expect(left.n).toBe(0)
  })

  test("an admin's revoke", async () => {
    const rex = await signedIn(people.rex!.email)
    expect(
      (await ownerBrowser.send("POST", `/api/members/${people.rex!.userId}/revoke-sessions`))
        .status,
    ).toBe(204)
    expect(await rex.me()).toBe(401)
  })

  test("deactivation", async () => {
    const dan = await signedIn(people.dan!.email)
    expect(
      (await ownerBrowser.send("POST", `/api/members/${people.dan!.userId}/deactivate`)).status,
    ).toBe(204)
    expect(await dan.me()).toBe(401)
  })

  test("a switch of provider", async () => {
    const sue = await signedIn(people.sue!.email)
    const back = await switchProvider(ownerBrowser, "builtin", {
      test: { _tag: "NewPassword", password: PASSWORD },
      confirm: () => ownerProof("auth.settings"),
    })
    expect(back.activated.status).toBe(204)
    expect(await sue.me()).toBe(401)
    currentPassword = PASSWORD
    ownerBrowser = await signedIn(owner.email, PASSWORD)
    await toGatekeeper()
  })

  test("the owner's recovery", async () => {
    const sue = await signedIn(people.sue!.email)
    await restart({ authRecovery: true })
    const rescued = new Browser(origin)
    const link = new URL((await runAs(db, system)(issueRecoveryLink(owner.userId))).url)
    expect((await rescued.send("POST", link.pathname)).status).toBe(302)
    const back = await switchProvider(rescued, "builtin", {
      test: { _tag: "NewPassword", password: PASSWORD },
      confirm: () => rescued.proof("auth.settings"),
    })
    expect(back.activated.status).toBe(204)
    await restart()
    const kept = new Browser(origin)
    kept.cookies.set("audit_session", sue.cookies.get("audit_session")!)
    Object.assign(kept, { ip: sue.ip })
    expect(await kept.me()).toBe(401)
  })
})
