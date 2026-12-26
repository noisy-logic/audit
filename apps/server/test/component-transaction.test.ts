/**
 * `host.transaction` through the real server: a component whose own tables are named like core's
 * (`messages`, `entities`, `references`, `docs`, `settings`) mixes its SQL with core services in
 * one transaction. Core's calls must read and write core's tables and the component's SQL its own,
 * before, between and after core calls and after a core call failed; both sides commit or roll
 * back together; and the pooled connections the app reuses afterwards keep core's search path.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace, PASSWORD } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const MIGRATION = `
create table messages (id serial primary key, body text not null);
create table entities (id serial primary key, name text not null);
create table "references" (id serial primary key, note text not null);
create table docs (id serial primary key, title text not null);
create table settings (id serial primary key, k text not null);
`

const SERVER = `
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const counts = async (q) => (await q("select (select count(*)::int from messages) as messages, (select count(*)::int from entities) as entities, (select count(*)::int from \\"references\\") as refs, (select count(*)::int from docs) as docs, (select count(*)::int from settings) as settings"))[0]
export default {
  activate: async (host) => {
    host.http.route("POST", "/tx", async ({ request, person }) => {
      const { channelId, failCore, failAfter } = await request.json()
      try {
        const out = await host.transaction(async (tx) => {
          await tx.query("insert into messages (body) values ('before')")
          await tx.query("insert into entities (name) values ('mine')")
          let coreError = null
          if (failCore) {
            try {
              await tx.chat.post(person, "00000000-0000-7000-8000-000000000000", "nowhere")
            } catch (error) {
              coreError = error.message
            }
          }
          const posted = await tx.chat.post(person, channelId, "from the component")
          await tx.query("insert into messages (body) values ('between')")
          const path = (await tx.query("select current_setting('search_path') as p"))[0].p
          const seen = await counts((text) => tx.query(text))
          await tx.query("insert into \\"references\\" (note) values ('after')")
          await tx.query("insert into docs (title) values ('mine')")
          await tx.query("insert into settings (k) values ('mine')")
          if (failAfter) throw new Error("undo everything")
          return { messageId: posted.messageId, path, seen, coreError }
        })
        return json(out)
      } catch (error) {
        return json({ error: error.message }, 409)
      }
    })
    host.http.route("GET", "/counts", async () =>
      json({ ...(await counts((text) => host.db.query(text))), path: (await host.db.query("select current_setting('search_path') as p"))[0].p }),
    )
  },
}
`

let db: TestDatabase
let running: RunningServer
let origin: string
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let ownerCookie: string
let memberCookie: string
let channelId: string

const json = async <A = Record<string, unknown>>(response: Response): Promise<A> =>
  (await response.json()) as A

const coreMessages = async () =>
  Number(
    (
      await db.superuser.unsafe<Array<{ n: number }>>(
        `select count(*)::int as n from public.messages where channel_id = '${channelId}'`,
      )
    )[0]!.n,
  )

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const file = await buildCustom(
    db.config.componentsDir,
    "txprobe",
    SERVER,
    { migrations: "migrations", server: "server.js" },
    { "migrations/0001_tables.sql": MIGRATION },
  )
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  const installed = await api.post("/api/admin/components/install", ownerCookie, {
    file,
    password: PASSWORD,
  })
  expect(installed.status).toBe(200)
  const channel = await runAs(
    db,
    member.actor,
  )(chat.createChannel.execute({ name: "component-tx", kind: "public" }))
  channelId = channel.id
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("core calls write core's tables and the component's SQL its own, in one commit", async () => {
  const before = await coreMessages()
  const answer = await json<{
    messageId: string
    path: string
    seen: Record<string, number>
    coreError: string | null
  }>(await api.post("/api/components/txprobe/tx", memberCookie, { channelId }))
  // Between core calls the component's own schema comes first again, and its `messages` count
  // only its own rows.
  expect(answer.path).toStartWith('"component_txprobe"')
  expect(answer.seen).toMatchObject({ messages: 2, entities: 1, refs: 0, docs: 0, settings: 0 })
  expect(await coreMessages()).toBe(before + 1)
  const [posted] = await db.superuser.unsafe<Array<{ id: string }>>(
    `select id from public.messages where id = '${answer.messageId}'`,
  )
  expect(posted?.id).toBe(answer.messageId)
  // The core entity of the message is core's; the component's `entities` holds its own row only.
  const [entity] = await db.superuser.unsafe<Array<{ type: string }>>(
    `select type from public.entities where id = '${answer.messageId}'`,
  )
  expect(entity?.type).toBe("message")
  const own = await json<Record<string, unknown>>(
    await api.get("/api/components/txprobe/counts", memberCookie),
  )
  expect(own).toMatchObject({ messages: 2, entities: 1, refs: 1, docs: 1, settings: 1 })
})

test("a failure after core calls rolls both sides back", async () => {
  const before = await coreMessages()
  const own = await json<Record<string, number>>(
    await api.get("/api/components/txprobe/counts", memberCookie),
  )
  const response = await api.post("/api/components/txprobe/tx", memberCookie, {
    channelId,
    failAfter: true,
  })
  expect(response.status).toBe(409)
  expect(await coreMessages()).toBe(before)
  const after = await json<Record<string, number>>(
    await api.get("/api/components/txprobe/counts", memberCookie),
  )
  expect(after).toEqual(own)
  // Nor was the message's audit entry or its event left behind.
  const [trail] = await db.superuser.unsafe<Array<{ n: number }>>(
    `select count(*)::int as n from trail_events where action = 'message.created' and meta->>'component' = 'txprobe'`,
  )
  expect(trail?.n).toBe(1)
})

test("a failed core call is undone alone; the transaction goes on with the right tables", async () => {
  const before = await coreMessages()
  const answer = await json<{ coreError: string | null; seen: Record<string, number> }>(
    await api.post("/api/components/txprobe/tx", memberCookie, { channelId, failCore: true }),
  )
  expect(answer.coreError).not.toBeNull()
  expect(await coreMessages()).toBe(before + 1)
  expect(answer.seen.messages).toBe(4)
})

test("connections the app reuses afterwards keep core's search path", async () => {
  // Many requests at once spread over the pool, including connections the component used.
  const answers = await Promise.all(
    Array.from({ length: 12 }, () =>
      api.get(`/api/chat/channels/${channelId}/messages?limit=50`, memberCookie),
    ),
  )
  for (const answer of answers) expect(answer.status).toBe(200)
  const listed = await json<{ messages?: ReadonlyArray<unknown> } | ReadonlyArray<unknown>>(
    answers[0]!,
  )
  const messages = Array.isArray(listed) ? listed : (listed.messages ?? [])
  expect(messages.length).toBeGreaterThanOrEqual(2)
  const own = await json<{ path: string }>(
    await api.get("/api/components/txprobe/counts", ownerCookie),
  )
  expect(own.path).toStartWith('"component_txprobe"')
})
