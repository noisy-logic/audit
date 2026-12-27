/**
 * Before-hooks through the real server: a hook changes a message's content but not its ids, a
 * veto refuses it, a hook that throws or passes its time limit is skipped for content and refuses
 * an invite, a replayed request (same Idempotency-Key) runs no hook, and a refusal leaves nothing
 * written.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import * as chat from "@audit/application/chat/commands"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace, PASSWORD } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
export default {
  register: (host) => {
    host.hooks.before("message.beforeCreate", async (input, context) => {
      await host.db.query("insert into calls (markdown, user_id) values ($1, $2)", [input.markdown, context.userId])
      if (input.markdown.includes("secret")) return { reject: "No secrets here" }
      if (input.markdown.includes("boom")) throw new Error("the hook broke")
      if (input.markdown.includes("slow")) await new Promise((done) => setTimeout(done, 3000))
      // Ids and anything but the editable fields are ignored.
      return { markdown: input.markdown.replace("cat", "dog"), channelId: "00000000-0000-7000-8000-000000000000" }
    })
    host.http.hook("GET", "/feeds/:file", async ({ params }) => new Response("feed " + params.file))
    host.hooks.before("invite.beforeCreate", async (input) => {
      if (input.email.startsWith("broken")) throw new Error("cannot check")
      return {}
    })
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

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

const post = (text: string, key?: string) =>
  fetch(`${origin}/api/chat/channels/${channelId}/messages`, {
    method: "POST",
    headers: {
      origin,
      cookie: memberCookie,
      "content-type": "application/json",
      ...(key === undefined ? {} : { "idempotency-key": key }),
    },
    body: JSON.stringify({ body: doc(text) }),
  })

const calls = async () =>
  Number(
    (
      await db.superuser.unsafe<Array<{ n: number }>>(
        "select count(*)::int as n from component_hooked.calls",
      )
    )[0]!.n,
  )

const stored = async () =>
  db.superuser.unsafe<Array<{ text: string; channel_id: string; author_id: string }>>(
    `select m.body::text as text, m.channel_id, m.author_id from public.messages m where m.channel_id = '${channelId}' order by m.id`,
  )

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const file = await buildCustom(
    db.config.componentsDir,
    "hooked",
    SERVER,
    {
      migrations: "migrations",
      contributes: {
        hooks: ["message.beforeCreate", "invite.beforeCreate"],
        aliases: [{ path: "/feeds/:file" }],
      },
    },
    {
      "migrations/0001_calls.sql":
        "create table calls (id serial primary key, markdown text not null, user_id text);",
    },
  )
  const port = freePort()
  origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer(
    { ...db.config, port, url: new URL(origin) },
    { gracefulStopMs: 500, componentLimits: { hookMs: 500 } },
  )
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  const installed = await api.post("/api/admin/components/install", ownerCookie, {
    file,
    password: PASSWORD,
  })
  expect(installed.status).toBe(200)
  channelId = (
    await runAs(db, member.actor)(chat.createChannel.execute({ name: "hooked", kind: "public" }))
  ).id
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("a hook changes the content, never the ids or the author, and sees the actor", async () => {
  const response = await post("a cat sat")
  expect(response.status).toBe(200)
  const rows = await stored()
  expect(rows.at(-1)?.text).toContain("a dog sat")
  expect(rows.at(-1)?.channel_id).toBe(channelId)
  expect(rows.at(-1)?.author_id).toBe(member.userId)
  const [call] = await db.superuser.unsafe<Array<{ user_id: string }>>(
    "select user_id from component_hooked.calls order by id desc limit 1",
  )
  expect(call?.user_id).toBe(member.userId)
})

test("a rewritten message keeps its mentions' and links' targets", async () => {
  const response = await fetch(`${origin}/api/chat/channels/${channelId}/messages`, {
    method: "POST",
    headers: { origin, cookie: memberCookie, "content-type": "application/json" },
    body: JSON.stringify({
      body: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "a cat for " },
              { type: "mention", attrs: { id: owner.userId, type: "user", label: "Owner" } },
              { type: "text", text: " in " },
              {
                type: "wikilink",
                attrs: { targetType: "channel", targetId: channelId, title: "hooked" },
              },
            ],
          },
        ],
      },
    }),
  })
  expect(response.status).toBe(200)
  const text = (await stored()).at(-1)?.text ?? ""
  expect(text).toContain("a dog for")
  expect(text).toContain(`"id": "${owner.userId}"`)
  expect(text).toContain(`"targetId": "${channelId}"`)
})

test("a veto refuses the change and leaves nothing written", async () => {
  const before = await stored()
  const response = await post("my secret")
  expect(response.status).toBe(422)
  expect(((await response.json()) as { message: string }).message).toContain("No secrets here")
  expect((await stored()).length).toBe(before.length)
})

test("a content hook that throws or passes its time limit is skipped", async () => {
  expect((await post("boom cat")).status).toBe(200)
  expect((await stored()).at(-1)?.text).toContain("boom cat")
  expect((await post("slow cat")).status).toBe(200)
  expect((await stored()).at(-1)?.text).toContain("slow cat")
})

test("a replayed request runs no hook and returns the first answer", async () => {
  const key = crypto.randomUUID()
  const first = await post("replayed cat", key)
  expect(first.status).toBe(200)
  const after = await calls()
  const again = await post("replayed cat", key)
  expect(again.status).toBe(200)
  expect(await calls()).toBe(after)
  expect(((await again.json()) as { id: string }).id).toBe(
    ((await first.json()) as { id: string }).id,
  )
})

test("a hook is not asked about a change its author may not make", async () => {
  const outsider = await addPerson(db, owner, "Olga", "guest")
  const cookie = await signIn(origin, outsider.email)
  const before = await calls()
  const response = await fetch(`${origin}/api/chat/channels/${channelId}/messages`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ body: doc("let me in") }),
  })
  expect(response.status).toBeGreaterThanOrEqual(400)
  expect(await calls()).toBe(before)
})

test("an invite hook that breaks refuses the invite (fail closed)", async () => {
  const refused = await api.post("/api/invites", ownerCookie, {
    email: "broken@example.test",
    role: "member",
  })
  expect(refused.status).toBe(422)
  const accepted = await api.post("/api/invites", ownerCookie, {
    email: "fine@example.test",
    role: "member",
  })
  expect(accepted.status).toBe(200)
  const [invites] = await db.superuser.unsafe<Array<{ n: number }>>(
    "select count(*)::int as n from invites where email = 'broken@example.test'",
  )
  expect(invites?.n).toBe(0)
})

test("a declared alias is served at its own path by the component's hook", async () => {
  const response = await fetch(`${origin}/feeds/team.ics`)
  expect(response.status).toBe(200)
  expect(await response.text()).toBe("feed team.ics")
  // Paths no component claims still reach the app.
  expect((await fetch(`${origin}/readyz`)).status).toBeLessThan(500)
})
