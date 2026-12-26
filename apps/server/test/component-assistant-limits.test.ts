/**
 * The assistant identity a component acts as (`person.assistant()`) has its own, shorter list of
 * commands: no access changes, deletions, audit entries or edits of the person's words. What it
 * writes for the person carries a mark, in the API and in the person's export.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { mkdir } from "node:fs/promises"
import { type RunningServer, startServer } from "../src/main.ts"
import { buildCustom, client, freePort, signIn } from "./component-helpers.ts"

const SERVER = `
const attempt = async (work) => {
  try {
    await work()
    return "done"
  } catch (error) {
    return String(error.message ?? error)
  }
}
export default {
  activate: async (host) => {
    host.http.route("POST", "/assist", async ({ request, person }) => {
      const { channelId } = await request.json()
      const own = await host.chat.post(person, channelId, "Mine")
      const ai = person.assistant()
      const posted = await host.chat.post(ai, channelId, "Written for you")
      return Response.json({
        messageId: posted.messageId,
        edit: await attempt(() => host.chat.edit(ai, own.messageId, "Rewritten")),
        trail: await attempt(() => host.trail.record({ action: "noted", as: ai, details: {} })),
        delegation: await attempt(() => host.delegations.grant(ai, "later")),
      })
    })
  },
}
`

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let owner: Person
let cookie: string

beforeAll(async () => {
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const bundle = await buildCustom(db.config.componentsDir, "helper", SERVER, {
    permissions: ["assistant"],
  })
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  cookie = await signIn(origin, owner.email)
  expect(
    (await api.confirmed("/api/admin/components/install", cookie, { file: bundle })).status,
  ).toBe(200)
}, 120_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

test("the assistant may post for the person but not rewrite, audit or delegate", async () => {
  const channel = (await (
    await api.post("/api/chat/channels", cookie, { name: "assist", kind: "public" })
  ).json()) as { id: string }
  const response = await api.post("/api/components/helper/assist", cookie, {
    channelId: channel.id,
  })
  expect(response.status).toBe(200)
  const answer = (await response.json()) as Record<string, string>
  expect(answer.edit).toContain("Components may not run message.edit")
  expect(answer.trail).toContain("Components may not run component.trail")
  expect(answer.delegation).toContain("Components may not run component.delegation.grant")

  const page = (await (
    await api.get(`/api/chat/channels/${channel.id}/messages`, cookie)
  ).json()) as { messages: ReadonlyArray<{ id: string; bodyText: string; assistedBy: unknown }> }
  const byText = Object.fromEntries(page.messages.map((m) => [m.bodyText, m.assistedBy]))
  expect(byText).toEqual({ Mine: null, "Written for you": "helper" })

  const exported = (await (await api.get("/api/me/export", cookie)).json()) as {
    messages: ReadonlyArray<{ id: string; assistedBy: unknown }>
  }
  expect(exported.messages.find((m) => m.id === answer.messageId)?.assistedBy).toBe("helper")
}, 60_000)
