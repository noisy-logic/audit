/**
 * What lets a person in without a session, kept by a component (a feed token in a table its
 * manifest declares as `sessionlessAccess`), goes in the transaction that revokes their access,
 * also while the component is disabled.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as identity from "@audit/application/identity/commands"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let ownerCookie: string
let bundle: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  bundle = await buildCustom(
    db.config.componentsDir,
    "feeds",
    `export default { activate: async () => {} }\n`,
    {
      migrations: "migrations",
      server: "server.js",
      contributes: { sessionlessAccess: [{ table: "feed_tokens", column: "user_id" }] },
    },
    {
      "migrations/0001_init.sql":
        "create table feed_tokens (user_id uuid primary key, token_hash text not null);\n",
    },
  )
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  ownerCookie = await signIn(origin, owner.email)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("deactivating a person deletes their feed token, while the component is disabled too", async () => {
  expect(
    (await api.confirmed("/api/admin/components/install", ownerCookie, { file: bundle })).status,
  ).toBe(200)
  await db.superuser`
    insert into component_feeds.feed_tokens (user_id, token_hash)
    values (${member.userId}, 'mia'), (${owner.userId}, 'owner')`
  expect((await api.post("/api/admin/components/feeds/disable", ownerCookie)).status).toBe(200)

  await runAs(db, owner.actor)(identity.deactivateMember.execute(member.userId))

  expect(await db.superuser`select token_hash from component_feeds.feed_tokens`).toEqual([
    { token_hash: "owner" },
  ])
}, 60_000)
