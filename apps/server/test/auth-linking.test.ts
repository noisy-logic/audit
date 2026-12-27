/**
 * Which person a provider's identity becomes: every step of the resolve order, and the ways an
 * address can be used to take an account that is not yours.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { issueServerCode } from "@audit/application/auth/reauth"
import { createDoc } from "@audit/application/docs/commands"
import * as identity from "@audit/application/identity/commands"
import * as roles from "@audit/application/roles/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId, TeamId } from "@audit/domain/ids"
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
const fake = makeFakeProvider({ id: "fake" })

let db: TestDatabase
let server: RunningServer
let origin = ""
let owner: Person
const people: Record<string, Person> = {}
let ceoAccount = ""
let attacker: Browser

const invite = async (email: string) =>
  (await runAs(db, owner.actor)(identity.createInvite.execute({ email, role: "member" }))).url

const accountsWith = async (email: string) =>
  (await db.superuser`select id from "user" where email = ${email}`).length

const linksOf = async (userId: string) =>
  (
    await db.superuser`select subject from identity_links where user_id = ${userId} and provider = 'fake'`
  ).map((row: { subject: string }) => row.subject)

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  server = await startServer(
    { ...db.config, port, url: new URL(origin), trustProxy: true, trustProxyHops: 1 },
    { gracefulStopMs: 500, authProviders: [fake.provider] },
  )
  owner = await setupWorkspace(db)
  for (const [key, name, role] of [
    ["max", "Max Member", "member"],
    ["mia", "Mia Mixed", "member"],
    ["kate", "Kate", "member"],
    ["carl", "Carl Custom", "member"],
    ["tina", "Tina Team", "member"],
    ["dora", "Dora Gone", "member"],
    ["ada", "Ada Admin", "admin"],
    ["abe", "Abe Admin", "admin"],
    ["lena", "Lena Live", "member"],
    ["sam", "Sam Secret", "member"],
    ["nora", "Nora New", "member"],
    ["otto", "Otto Promoted", "member"],
    ["vic", "Vic Racing", "member"],
    ["rex", "Rex Removed", "member"],
    ["ria", "Ria Unlinked", "member"],
    ["lou", "Lou Linked", "member"],
    ["dee", "Dee Deactivated", "member"],
  ] as const) {
    people[key] = await addPerson(db, owner, name, role)
  }
  // A custom role holding something members do not, directly and through a team.
  const auditors = await runAs(
    db,
    owner.actor,
  )(roles.createRole.execute({ name: "Auditors", permissions: ["trail.read"] }))
  await runAs(
    db,
    owner.actor,
  )(roles.assignRole.execute({ roleId: auditors, userId: people.carl!.userId } as never))
  const team = await runAs(
    db,
    owner.actor,
  )(identity.createTeam.execute({ name: "Auditing", slug: "auditing" }))
  await runAs(
    db,
    owner.actor,
  )(roles.assignRole.execute({ roleId: auditors, teamId: team as TeamId } as never))
  await runAs(
    db,
    owner.actor,
  )(
    identity.setTeamMember.execute({
      teamId: team as TeamId,
      userId: people.tina!.userId,
      role: "member",
    }),
  )
  await runAs(db, owner.actor)(identity.deactivateMember.execute(people.dora!.userId))
  await runAs(db, owner.actor)(identity.deactivateMember.execute(people.dee!.userId))

  // Someone allowed to invite claims the CEO's invite first, with a built-in password.
  const ceoInvite = await invite("ceo@example.test")
  ceoAccount = await runAs(
    db,
    system,
  )(
    identity.acceptInvite.execute({
      token: ceoInvite.split("/join/")[1]!,
      name: "Not the CEO",
      password: "the claimant's password",
    }),
  )
  attacker = new Browser(origin)
  expect((await attacker.signIn("ceo@example.test", "the claimant's password")).status).toBe(200)

  await invite("new.person@example.test")
  await invite("unverified@example.test")
  await invite("race@example.test")

  fake.add({ subject: "s-owner", email: owner.email, password: "owner" })
  fake.add({ subject: "s-max", email: people.max!.email, password: "max" })
  fake.add({ subject: "s-mia", email: "Mia.Mixed@Example.Test", password: "mia" })
  fake.add({ subject: "s-kate", email: "\u212Aate@example.test", password: "kate" })
  fake.add({ subject: "s-carl", email: people.carl!.email, password: "carl" })
  fake.add({ subject: "s-tina", email: people.tina!.email, password: "tina" })
  fake.add({ subject: "s-dora", email: people.dora!.email, password: "dora" })
  fake.add({ subject: "s-ada", email: people.ada!.email, password: "ada" })
  fake.add({ subject: "s-ceo", email: "ceo@example.test", password: "ceo" })
  fake.add({
    subject: "s-new",
    email: "new.person@example.test",
    password: "new",
    name: "New Person",
  })
  fake.add({
    subject: "s-unverified",
    email: "unverified@example.test",
    password: "unverified",
    emailVerified: false,
  })

  const ownerBrowser = new Browser(origin)
  await ownerBrowser.signIn(owner.email, PASSWORD)
  const switched = await switchProvider(ownerBrowser, "fake", {
    settings: { issuer: ISSUER },
    linkByEmail: true,
    test: { _tag: "Credentials", email: owner.email, password: "owner" },
    confirm: () => ownerBrowser.proof("auth.settings", { password: PASSWORD }),
  })
  expect(switched.activated.status).toBe(204)
}, 60_000)

afterAll(async () => {
  await server?.stop()
  await db?.drop()
})

const signIn = (email: string, password: string) => new Browser(origin).signIn(email, password)

describe("the resolve order", () => {
  test("a verified address links a person holding only the member defaults, once", async () => {
    expect((await signIn(people.max!.email, "max")).body).toMatchObject({
      userId: people.max!.userId,
    })
    expect(await linksOf(people.max!.userId)).toEqual(["s-max"])
    // Their built-in password, from before, is gone.
    const [row] =
      await db.superuser`select password from account where user_id = ${people.max!.userId}`
    expect(row.password).toBeNull()
  })

  test("a link holds when the address changes at the provider", async () => {
    fake.control.accounts.get(people.max!.email)!.email = "max.elsewhere@example.test"
    expect((await signIn(people.max!.email, "max")).body).toMatchObject({
      userId: people.max!.userId,
    })
  })

  test("case does not matter, letters outside ASCII never match", async () => {
    expect((await signIn("mia.mixed@example.test", "mia")).body).toMatchObject({
      userId: people.mia!.userId,
    })
    // The Kelvin sign lowercases to an ASCII k: kate@example.test is not this identity.
    expect((await signIn("\u212Aate@example.test", "kate")).status).toBe(401)
    expect(await linksOf(people.kate!.userId)).toEqual([])
  })

  test("someone holding more than the member defaults is never linked by address", async () => {
    for (const [key, password] of [
      ["ada", "ada"],
      ["carl", "carl"],
      ["tina", "tina"],
    ] as const) {
      expect((await signIn(people[key]!.email, password)).status).toBe(401)
      expect(await linksOf(people[key]!.userId)).toEqual([])
    }
  })

  test("a deactivated account refuses and nothing further is tried", async () => {
    expect((await signIn(people.dora!.email, "dora")).status).toBe(401)
    expect(await accountsWith(people.dora!.email)).toBe(1)
    expect(await linksOf(people.dora!.userId)).toEqual([])
  })

  test("an invite to a verified address creates the account, with no local password", async () => {
    const answer = await signIn("new.person@example.test", "new")
    expect(answer.status).toBe(200)
    const [row] = await db.superuser`
      select u.id, m.role, (select count(*)::int from account a where a.user_id = u.id) as credentials
      from "user" u join workspace_members m on m.user_id = u.id where u.email = 'new.person@example.test'`
    expect(row).toMatchObject({ role: "member", credentials: 0 })
    const [used] =
      await db.superuser`select use_count from invites where email = 'new.person@example.test'`
    expect(used.use_count).toBe(1)
  })

  test("an unvouched address says nothing about a deactivated account behind it", async () => {
    fake.add({
      subject: "s-dora-unverified",
      email: people.dora!.email,
      password: "dora2",
      emailVerified: false,
    })
    expect((await signIn(people.dora!.email, "dora2")).status).toBe(401)
    const [last] = await db.superuser`
      select meta->'details'->>'reason' as reason from trail_events
      where action = 'auth.sign_in_failed' and meta->'details'->>'subject' = 's-dora-unverified'`
    expect(last.reason).toBe("needs_admin")
  })

  test("a refused test sign-in leaves no provider session behind", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    const live = () =>
      [...fake.control.sessions.values()].filter((state) => state === "valid").length
    const before = live()
    // Someone else's account: refused as the owner's test.
    const tested = await ownerBrowser.json("POST", "/api/auth/providers/fake/test", {
      _tag: "Credentials",
      email: people.max!.email,
      password: "max",
    })
    expect(tested.status).toBe(422)
    expect(live()).toBe(before)
  })

  test("a right password with a second step tells nothing about whom this app does not sign in", async () => {
    const failures = async (email: string) =>
      (
        await db.superuser`select count(*)::int as n from trail_events
          where action = 'auth.sign_in_failed' and meta->'details'->>'email' = ${email}`
      )[0].n as number
    // Someone the provider has and this app does not, and a deactivated person whose address
    // there is another: the right password gets the same answer as a wrong one, and is recorded.
    fake.add({ subject: "s-stranger", email: "stranger@example.test", password: "s", totp: "1" })
    fake.add({ subject: "s-dee-2", email: "dee.there@example.test", password: "d", totp: "1" })
    await db.superuser`insert into identity_links (provider, issuer, subject, user_id, linked_by)
      values ('fake', ${ISSUER}, 's-dee-2', ${people.dee!.userId}, 'admin')`
    for (const [email, password] of [
      ["stranger@example.test", "s"],
      ["dee.there@example.test", "d"],
    ] as const) {
      const right = await signIn(email, password)
      const wrong = await signIn(email, "not it")
      expect({ email, right }).toEqual({ email, right: wrong })
      expect(await failures(email)).toBe(2)
    }
    // Someone linked whose address there is another still gets the second step.
    fake.add({ subject: "s-lou-2fa", email: "lou.there@example.test", password: "m", totp: "7" })
    await db.superuser`insert into identity_links (provider, issuer, subject, user_id, linked_by)
      values ('fake', ${ISSUER}, 's-lou-2fa', ${people.lou!.userId}, 'admin')`
    expect((await signIn("lou.there@example.test", "m")).body).toEqual({
      _tag: "SecondFactor",
      methods: ["totp"],
    })
  })

  test("an address the provider does not vouch for claims no invite", async () => {
    expect((await signIn("unverified@example.test", "unverified")).status).toBe(401)
    expect(await accountsWith("unverified@example.test")).toBe(0)
  })

  test("two identities racing for one invite: one account, and the other is refused", async () => {
    fake.control.accounts.set("race@example.test", {
      subject: "s-race-1",
      email: "race@example.test",
      emailVerified: true,
      name: null,
      password: "race",
    })
    fake.control.accounts.set("race2", {
      subject: "s-race-2",
      email: "race@example.test",
      emailVerified: true,
      name: null,
      password: "race",
    })
    const [first, second] = await Promise.all([
      signIn("race@example.test", "race"),
      signIn("race2", "race"),
    ])
    expect([first.status, second.status].toSorted()).toEqual([200, 401])
    expect(await accountsWith("race@example.test")).toBe(1)
  })
})

describe("an invite someone else claimed first", () => {
  test("the real owner of the address takes the account over, and the claimant is out", async () => {
    expect(await attacker.me()).toBe(401) // the switch already ended every session
    const ceo = await signIn("ceo@example.test", "ceo")
    expect(ceo.body).toMatchObject({ userId: ceoAccount })
    const [credential] =
      await db.superuser`select password from account where user_id = ${ceoAccount}`
    expect(credential.password).toBeNull()
    const told = await db.superuser`
      select user_id from notifications where kind = 'account_linked' and entity_id = ${ceoAccount}`
    expect(told.map((row: { user_id: string }) => row.user_id).toSorted()).toEqual(
      [ceoAccount, owner.userId].toSorted(),
    )
    const [trail] = await db.superuser`
      select count(*)::int as n from trail_events where action = 'auth.account_linked' and entity_id = ${ceoAccount}`
    expect(trail.n).toBe(1)
  })
})

describe("linking by hand", () => {
  const link = (
    browser: Browser,
    userId: string,
    subject: string,
    headers: Record<string, string> = {},
  ) =>
    browser.send(
      "POST",
      `/api/members/${userId}/identities`,
      { provider: "fake", issuer: ISSUER, subject },
      headers,
    )

  test("follows the rules of acting on a person, with a proof for the privileged", async () => {
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    const adaLinked = await link(ownerBrowser, people.ada!.userId, "s-ada")
    // An admin's account needs the owner's proof.
    expect(adaLinked.status).toBe(403)
    const code = (await runAs(db, system)(issueServerCode(owner.userId))).code
    const proof = await ownerBrowser.proof("identity.link", { serverCode: code })
    expect((await link(ownerBrowser, people.ada!.userId, "s-ada", proof)).status).toBe(204)
    expect((await signIn(people.ada!.email, "ada")).body).toMatchObject({
      userId: people.ada!.userId,
    })

    const adaBrowser = new Browser(origin)
    await adaBrowser.signIn(people.ada!.email, "ada")
    // An admin may only propose a link for a plain member, and none for another admin.
    fake.add({ subject: "s-kate-2", email: "kate.second@example.test", password: "kate2" })
    expect((await link(adaBrowser, people.kate!.userId, "s-kate-2")).status).toBe(204)
    expect((await signIn("kate.second@example.test", "kate2")).status).toBe(401)
    expect((await link(adaBrowser, people.abe!.userId, "s-abe")).status).toBe(403)
    // The owner confirms it, with a proof; then it signs in.
    const kateLink = (
      await ownerBrowser.json<Array<{ id: string; subject: string; confirmedAt: string | null }>>(
        "GET",
        `/api/members/${people.kate!.userId}/identities`,
      )
    ).body.find((row) => row.subject === "s-kate-2")!
    expect(kateLink.confirmedAt).toBeNull()
    const confirmUrl = `/api/members/${people.kate!.userId}/identities/${kateLink.id}/confirm`
    expect((await adaBrowser.send("POST", confirmUrl)).status).toBe(403)
    expect((await ownerBrowser.send("POST", confirmUrl)).status).toBe(403)
    const confirmProof = await ownerBrowser.proof("identity.link", {
      serverCode: (await runAs(db, system)(issueServerCode(owner.userId))).code,
    })
    expect((await ownerBrowser.send("POST", confirmUrl, undefined, confirmProof)).status).toBe(204)
    expect((await signIn("kate.second@example.test", "kate2")).body).toMatchObject({
      userId: people.kate!.userId,
    })
    // A subject already linked stays where it is.
    expect((await link(adaBrowser, people.mia!.userId, "s-max")).status).toBe(409)
    const maxBrowser = new Browser(origin)
    await maxBrowser.signIn(people.max!.email, "max")
    expect((await link(maxBrowser, people.kate!.userId, "s-anything")).status).toBe(403)
  })

  /** A proof for `identity.link`, from a code printed on the server (the fake cannot reauthenticate). */
  const linkProof = async (browser: Browser, person: Person) =>
    browser.proof("identity.link", {
      serverCode: (await runAs(db, system)(issueServerCode(person.userId))).code,
    })

  test("linking and unlinking close the person's live updates and editing", async () => {
    const lena = people.lena!
    fake.add({ subject: "s-lena", email: lena.email, password: "lena" })
    const doc = await runAs(
      db,
      owner.actor,
    )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Linked" }))
    await db.superuser`insert into access_entries (resource_id, principal_type, principal_id, role, granted_by) values (${doc.id}, 'user', ${lena.userId}, 'editor', ${owner.userId})`
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    const lenaBrowser = new Browser(origin)
    expect((await lenaBrowser.signIn(lena.email, "lena")).body).toMatchObject({
      userId: lena.userId,
    })
    const working = async () => {
      const live = await subscribe(lenaBrowser)
      expect(live.accepted).toBe(true)
      const editing = coEdit(lenaBrowser, doc.id)
      expect(await editing.authenticated).toBe(true)
      return { live, editing }
    }

    // A second sign-in linked by hand, at another issuer of the same provider.
    const before = await working()
    const linked = await ownerBrowser.send(
      "POST",
      `/api/members/${lena.userId}/identities`,
      { provider: "fake", issuer: "https://second.fake.example", subject: "s-lena-elsewhere" },
      await linkProof(ownerBrowser, owner),
    )
    expect(linked.status).toBe(204)
    expect(await within(before.live.closed, 2_000)).toBe(CLOSE_ACCESS_CHANGED)
    expect(await within(before.editing.closed, 2_000)).not.toBe("pending")
    before.editing.destroy()

    const after = await working()
    const links = await ownerBrowser.json<Array<{ id: string; issuer: string }>>(
      "GET",
      `/api/members/${lena.userId}/identities`,
    )
    const current = links.body.find((row) => row.issuer === ISSUER)!
    expect(
      (await ownerBrowser.send("DELETE", `/api/members/${lena.userId}/identities/${current.id}`))
        .status,
    ).toBe(204)
    expect(await within(after.live.closed, 2_000)).toBe(CLOSE_ACCESS_CHANGED)
    expect(await within(after.editing.closed, 2_000)).not.toBe("pending")
    after.editing.destroy()
    expect(await lenaBrowser.me()).toBe(401)
  }, 30_000)

  test("an admin who lacks a permission the person holds can neither link nor unlink them", async () => {
    // A permission only the owner holds by default, given to a member through a custom role.
    await db.superuser`insert into permissions (id, component_id, scope, grantable, default_roles, title, description)
      values ('vault:open', 'vault', 'workspace', true, '{owner}', '{"en":"Open"}', '{"en":""}')`
    const keepers = await runAs(
      db,
      owner.actor,
    )(roles.createRole.execute({ name: "Keepers", permissions: ["vault:open" as never] }))
    const sam = people.sam!
    await runAs(
      db,
      owner.actor,
    )(roles.assignRole.execute({ roleId: keepers, userId: sam.userId } as never))
    fake.add({ subject: "s-sam", email: sam.email, password: "sam" })

    const adaBrowser = new Browser(origin)
    await adaBrowser.signIn(people.ada!.email, "ada")
    const body = { provider: "fake", issuer: ISSUER, subject: "s-sam" }
    const refusedLink = await adaBrowser.json<{ message: string }>(
      "POST",
      `/api/members/${sam.userId}/identities`,
      body,
      await linkProof(adaBrowser, people.ada!),
    )
    expect(refusedLink.status).toBe(403)
    expect(refusedLink.body.message).toContain("vault:open")
    expect(await linksOf(sam.userId)).toEqual([])

    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    expect(
      (
        await ownerBrowser.send(
          "POST",
          `/api/members/${sam.userId}/identities`,
          body,
          await linkProof(ownerBrowser, owner),
        )
      ).status,
    ).toBe(204)
    const samBrowser = new Browser(origin)
    expect((await samBrowser.signIn(sam.email, "sam")).status).toBe(200)
    const links = await ownerBrowser.json<Array<{ id: string }>>(
      "GET",
      `/api/members/${sam.userId}/identities`,
    )
    const refusedUnlink = await adaBrowser.json<{ message: string }>(
      "DELETE",
      `/api/members/${sam.userId}/identities/${links.body[0]!.id}`,
      undefined,
      await linkProof(adaBrowser, people.ada!),
    )
    expect(refusedUnlink.status).toBe(403)
    expect(refusedUnlink.body.message).toContain("vault:open")
    expect(await linksOf(sam.userId)).toEqual(["s-sam"])
    expect(await samBrowser.me()).toBe(200)
  })

  test("a built-in sign-in links only to its own account", async () => {
    // The takeover: an admin plants their own second account's built-in subject on a member.
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    const adaBrowser = new Browser(origin)
    await adaBrowser.signIn(people.ada!.email, "ada")
    for (const [browser, headers] of [
      [adaBrowser, {}],
      [ownerBrowser, await linkProof(ownerBrowser, owner)],
    ] as const) {
      const planted = await browser.send(
        "POST",
        `/api/members/${people.nora!.userId}/identities`,
        { provider: "builtin", issuer: "audit", subject: people.ada!.userId },
        headers,
      )
      expect(planted.status).toBe(422)
    }
    expect(
      (
        await db.superuser`select count(*)::int as n from identity_links where provider = 'builtin' and subject = ${people.ada!.userId} and user_id = ${people.nora!.userId}`
      )[0].n,
    ).toBe(0)
  })

  test("an admin's link is a proposal: it signs nobody in, and the person and owner hear of it", async () => {
    const nora = people.nora!
    fake.add({ subject: "s-nora", email: nora.email, password: "nora" })
    fake.add({ subject: "s-intruder", email: "intruder@example.test", password: "intruder" })
    const adaBrowser = new Browser(origin)
    await adaBrowser.signIn(people.ada!.email, "ada")
    expect((await link(adaBrowser, nora.userId, "s-intruder")).status).toBe(204)
    expect((await signIn("intruder@example.test", "intruder")).status).toBe(401)
    const told = await db.superuser`
      select user_id from notifications where kind = 'identity_linked' and entity_id = ${nora.userId}`
    expect(told.map((row: { user_id: string }) => row.user_id).toSorted()).toEqual(
      [nora.userId, owner.userId].toSorted(),
    )
    // The person sees it and removes it; then signs in through their own address.
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    const proposal = (
      await ownerBrowser.json<Array<{ id: string; subject: string }>>(
        "GET",
        `/api/members/${nora.userId}/identities`,
      )
    ).body.find((row) => row.subject === "s-intruder")!
    expect(
      (
        await ownerBrowser.send(
          "DELETE",
          `/api/members/${nora.userId}/identities/${proposal.id}`,
          undefined,
          await linkProof(ownerBrowser, owner),
        )
      ).status,
    ).toBe(204)
    const noraBrowser = new Browser(origin)
    expect((await noraBrowser.signIn(nora.email, "nora")).body).toMatchObject({
      userId: nora.userId,
    })
    // A proposal at another issuer: listed for her, confirmed by her, removed by her.
    expect(
      (
        await adaBrowser.send("POST", `/api/members/${nora.userId}/identities`, {
          provider: "fake",
          issuer: "https://second.fake.example",
          subject: "s-nora-second",
        })
      ).status,
    ).toBe(204)
    const own = await noraBrowser.json<Array<{ id: string; issuer: string; confirmedAt: unknown }>>(
      "GET",
      "/api/auth/identities",
    )
    const second = own.body.find((row) => row.issuer === "https://second.fake.example")!
    expect(second.confirmedAt).toBeNull()
    // Nobody else confirms it in her name.
    expect(
      (await adaBrowser.send("POST", `/api/auth/identities/${second.id}/confirm`)).status,
    ).toBe(404)
    expect(
      (await noraBrowser.send("POST", `/api/auth/identities/${second.id}/confirm`)).status,
    ).toBe(204)
    const [confirmed] =
      await db.superuser`select confirmed_by from identity_links where id = ${second.id}`
    expect(confirmed.confirmed_by).toBe("person")
    expect((await noraBrowser.send("DELETE", `/api/auth/identities/${second.id}`)).status).toBe(204)
    expect(await linksOf(nora.userId)).toEqual(["s-nora"])
    // Removing a link she did not sign in with keeps her session.
    expect(await noraBrowser.me()).toBe(200)
  })

  test("a promotion ends the links an admin made that the owner never confirmed", async () => {
    const otto = people.otto!
    fake.add({ subject: "s-otto-planted", email: "planted@example.test", password: "planted" })
    const adaBrowser = new Browser(origin)
    await adaBrowser.signIn(people.ada!.email, "ada")
    expect((await link(adaBrowser, otto.userId, "s-otto-planted")).status).toBe(204)
    // Confirmed by the person (from a session at another issuer, before a switch to this one).
    await db.superuser`update identity_links set confirmed_at = now(), confirmed_by = 'person' where subject = 's-otto-planted'`
    const planted = new Browser(origin)
    expect((await planted.signIn("planted@example.test", "planted")).body).toMatchObject({
      userId: otto.userId,
    })
    const live = await subscribe(planted)
    expect(live.accepted).toBe(true)

    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    expect(
      (
        await ownerBrowser.send(
          "POST",
          "/api/members/role",
          { userId: otto.userId, role: "admin" },
          await ownerBrowser.proof("roles.manage", {
            serverCode: (await runAs(db, system)(issueServerCode(owner.userId))).code,
          }),
        )
      ).status,
    ).toBe(204)
    expect(await planted.me()).toBe(401)
    expect(await within(live.closed, 2_000)).not.toBe("pending")
    expect(await linksOf(otto.userId)).toEqual([])
    expect((await signIn("planted@example.test", "planted")).status).toBe(401)
  })

  test("a sign-in racing an unlink leaves no session behind", async () => {
    const vic = people.vic!
    fake.add({ subject: "s-vic", email: vic.email, password: "vic" })
    expect((await signIn(vic.email, "vic")).status).toBe(200)
    // An unlink in progress: it holds the person's row while it removes the link and ends the
    // sessions, and a sign-in arrives in the middle of it.
    const unlinking = Promise.withResolvers<void>()
    const committed = db.superuser.begin(async (tx) => {
      await tx`select id from "user" where id = ${vic.userId} for update`
      await unlinking.promise
      await tx`delete from identity_links where user_id = ${vic.userId} and provider = 'fake'`
      await tx`update auth_sessions set revoked_at = now() where user_id = ${vic.userId} and revoked_at is null`
    })
    const racing = signIn(vic.email, "vic")
    expect(await within(racing, 500)).toBe("pending")
    unlinking.resolve()
    await committed
    expect((await racing).status).not.toBe(200)
    const [live] = await db.superuser`
      select count(*)::int as n from auth_sessions where user_id = ${vic.userId} and revoked_at is null`
    expect(live.n).toBe(0)
  })

  test("a removed link stays removed: the identity does not link itself again by address", async () => {
    const { rex, ria } = people as Record<"rex" | "ria", Person>
    fake.add({ subject: "s-rex", email: rex.email, password: "rex" })
    fake.add({ subject: "s-ria", email: ria.email, password: "ria" })
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")

    // The person removes their own link.
    const rexBrowser = new Browser(origin)
    expect((await rexBrowser.signIn(rex.email, "rex")).status).toBe(200)
    const rexLink = (
      await rexBrowser.json<Array<{ id: string; provider: string }>>("GET", "/api/auth/identities")
    ).body.find((row) => row.provider === "fake")
    expect((await rexBrowser.send("DELETE", `/api/auth/identities/${rexLink!.id}`)).status).toBe(
      204,
    )
    expect((await signIn(rex.email, "rex")).status).toBe(401)
    expect(await linksOf(rex.userId)).toEqual([])

    // An admin removes someone's link.
    expect((await signIn(ria.email, "ria")).status).toBe(200)
    const riaLink = (
      await ownerBrowser.json<Array<{ id: string; provider: string }>>(
        "GET",
        `/api/members/${ria.userId}/identities`,
      )
    ).body.find((row) => row.provider === "fake")
    expect(
      (await ownerBrowser.send("DELETE", `/api/members/${ria.userId}/identities/${riaLink!.id}`))
        .status,
    ).toBe(204)
    expect((await signIn(ria.email, "ria")).status).toBe(401)
    expect(await linksOf(ria.userId)).toEqual([])

    // The way back is a link by hand, here the owner's, with a proof.
    const code = (await runAs(db, system)(issueServerCode(owner.userId))).code
    const proof = await ownerBrowser.proof("identity.link", { serverCode: code })
    expect(
      (
        await ownerBrowser.send(
          "POST",
          `/api/members/${ria.userId}/identities`,
          { provider: "fake", issuer: ISSUER, subject: "s-ria" },
          proof,
        )
      ).status,
    ).toBe(204)
    expect((await signIn(ria.email, "ria")).status).toBe(200)
  })

  test("unlinking ends the person's sessions", async () => {
    const maxBrowser = new Browser(origin)
    await maxBrowser.signIn(people.max!.email, "max")
    const ownerBrowser = new Browser(origin)
    await ownerBrowser.signIn(owner.email, "owner")
    const links = await ownerBrowser.json<Array<{ id: string; provider: string }>>(
      "GET",
      `/api/members/${people.max!.userId}/identities`,
    )
    const fakeLink = links.body.find((row) => row.provider === "fake")!
    expect(
      (
        await ownerBrowser.send(
          "DELETE",
          `/api/members/${people.max!.userId}/identities/${fakeLink.id}`,
        )
      ).status,
    ).toBe(204)
    expect(await maxBrowser.me()).toBe(401)
  })
})
