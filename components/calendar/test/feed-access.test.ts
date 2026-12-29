/**
 * The feed address is a way in without a session: what ends a person's credentials ends it, in the
 * same command, whether the calendar is enabled or not. A deactivation, a built-in sign-in link
 * the person removes, and the account taken over by its address's real owner at a provider (the
 * recovery of an account someone else claimed) each delete the person's feed token, and the
 * address answers 404 from then on, also once a disabled calendar is enabled again.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { deactivateMember } from "@audit/application/identity/commands"
import type { UserId } from "@audit/domain/ids"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { Browser, switchProvider } from "@audit/server/test/auth-helpers.ts"
import { freePort } from "@audit/server/test/component-helpers.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { makeFakeProvider } from "@audit/testkit/fake-provider"
import { addPerson, PASSWORD, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"

setDefaultTimeout(120_000)

const fake = makeFakeProvider({ id: "fake" })

let db: TestDatabase
let server: RunningServer
let origin = ""
let owner: Person
let ownerBrowser: Browser
const people: Record<string, Person> = {}
const feeds: Record<string, string> = {}
const browsers: Record<string, Browser> = {}

const setCalendar = async (state: "enable" | "disable") => {
  const response = await ownerBrowser.send(
    "POST",
    `/api/admin/components/calendar/${state}`,
    undefined,
    state === "enable" ? await ownerBrowser.proof("components.manage", { password: PASSWORD }) : {},
  )
  expect(response.status).toBe(200)
}

/** `key` removes their built-in sign-in, through the app; another one stays, as the last must. */
const removeBuiltin = async (key: string) => {
  await db.superuser`insert into identity_links (provider, issuer, subject, user_id, linked_by)
    values ('fake', 'https://idp.fake.example', ${`s-other-${key}`}, ${people[key]!.userId}, 'admin')`
  const [link] = await db.superuser`
    select id from identity_links where user_id = ${people[key]!.userId} and provider = 'builtin'`
  const response = await browsers[key]!.send("DELETE", `/api/auth/identities/${link?.id}`)
  expect(response.ok).toBe(true)
}

/** Whether `key`'s token is kept, and what their feed address answers. */
const feedOf = async (key: string) => {
  const person = people[key]!
  const rows = await db.superuser`
    select 1 from component_calendar.feed_tokens where user_id = ${person.userId}`
  return { kept: rows.length === 1, status: (await fetch(`${origin}${feeds[key]}`)).status }
}

beforeAll(async () => {
  db = await makeTestDatabase()
  // Before the first start: the calendar core's migrations made is adopted, installed and off.
  owner = await setupWorkspace(db)
  const port = freePort()
  origin = `http://localhost:${port}`
  server = await startServer(
    { ...db.config, port, url: new URL(origin), trustProxy: true, trustProxyHops: 1 },
    { gracefulStopMs: 500, authProviders: [fake.provider] },
  )
  ownerBrowser = new Browser(origin)
  expect((await ownerBrowser.signIn(owner.email, PASSWORD)).status).toBe(200)
  await setCalendar("enable")
  for (const key of ["dan", "dora", "lia", "leo", "max", "kim", "zoe"]) {
    const person = await addPerson(db, owner, key, "member")
    people[key] = person
    const browser = new Browser(origin)
    browsers[key] = browser
    expect((await browser.signIn(person.email, PASSWORD)).status).toBe(200)
    const made = await browser.json<{ url: string }>("POST", "/api/components/calendar/feed")
    expect(made.status).toBe(200)
    feeds[key] = made.body.url
  }
}, 120_000)

afterAll(async () => {
  await server?.stop()
  await db?.drop()
})

test("a deactivation ends the feed, while the calendar is disabled too", async () => {
  await runAs(db, owner.actor)(deactivateMember.execute(people.dan!.userId as UserId))
  expect(await feedOf("dan")).toEqual({ kept: false, status: 404 })

  await setCalendar("disable")
  await runAs(db, owner.actor)(deactivateMember.execute(people.dora!.userId as UserId))
  await setCalendar("enable")
  expect(await feedOf("dora")).toEqual({ kept: false, status: 404 })
  expect(await feedOf("zoe")).toEqual({ kept: true, status: 200 })
})

test("removing one's built-in sign-in ends the feed, while the calendar is disabled too", async () => {
  await removeBuiltin("lia")
  expect(await feedOf("lia")).toEqual({ kept: false, status: 404 })

  await setCalendar("disable")
  await removeBuiltin("leo")
  await setCalendar("enable")
  expect(await feedOf("leo")).toEqual({ kept: false, status: 404 })
  expect(await feedOf("zoe")).toEqual({ kept: true, status: 200 })
})

test("the address's owner at a provider taking the account over ends the feed, while the calendar is disabled too", async () => {
  fake.add({ subject: "s-owner", email: owner.email, password: "owner" })
  fake.add({ subject: "s-max", email: people.max!.email, password: "max" })
  fake.add({ subject: "s-kim", email: people.kim!.email, password: "kim" })
  const switched = await switchProvider(ownerBrowser, "fake", {
    settings: { issuer: "https://idp.fake.example" },
    linkByEmail: true,
    test: { _tag: "Credentials", email: owner.email, password: "owner" },
    confirm: () => ownerBrowser.proof("auth.settings", { password: PASSWORD }),
  })
  expect(switched.activated.status).toBe(204)
  ownerBrowser = new Browser(origin)
  expect((await ownerBrowser.signIn(owner.email, "owner")).status).toBe(200)

  expect((await new Browser(origin).signIn(people.max!.email, "max")).status).toBe(200)
  expect(await feedOf("max")).toEqual({ kept: false, status: 404 })

  await setCalendar("disable")
  expect((await new Browser(origin).signIn(people.kim!.email, "kim")).status).toBe(200)
  expect((await feedOf("kim")).kept).toBe(false)
  expect((await feedOf("zoe")).kept).toBe(true)
})
