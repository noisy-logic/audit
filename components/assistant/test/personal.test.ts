/**
 * A person's assistant data on a real server: their export holds their conversations with what
 * was said, their proposals, preferences, doc upkeep and the digests they turned on; deleting them
 * erases all of it, and the delegations those ran on, also while the assistant is disabled, and
 * leaves everyone else's. The model is a scripted server on the own network.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { createProject } from "@audit/application/projects/commands"
import { deleteMember } from "@audit/application/people/commands"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import type { UserId } from "@audit/domain/ids"
import { type Person, runAs } from "@audit/testkit/fixtures"
import { eventsOf, scriptedModel } from "./support/model.ts"

setDefaultTimeout(60_000)

const BASE = "/api/components/assistant"
const model = scriptedModel()
let models: Bun.Server<undefined>
let server: TestServer
let ana: { person: Person; cookie: string }
let mia: { person: Person; cookie: string }

const json = async <A>(response: Response): Promise<A> => {
  const text = await response.text()
  if (!response.ok) throw new Error(`${response.status}: ${text}`)
  return JSON.parse(text) as A
}

/** A conversation of `who` with one turn, the model answering `answer`. */
const converse = async (who: { cookie: string }, title: string, answer: string) => {
  const conversation = await json<{ id: string }>(
    await server.fetch("POST", `${BASE}/conversations`, who.cookie, { title }),
  )
  model.script.push({ text: answer })
  const turn = await server.fetch(
    "POST",
    `${BASE}/conversations/${conversation.id}/messages`,
    who.cookie,
    { text: "Hello" },
  )
  expect(JSON.stringify(await eventsOf(turn))).toContain(answer)
  return conversation.id
}

/** What the assistant's tables and core's keep for `userId`, by table. */
const keptFor = async (userId: string) => {
  const [row] = await server.db.superuser`
    select
      (select count(*)::int from component_assistant.ai_conversations where user_id = ${userId})
        as conversations,
      (select count(*)::int from component_assistant.ai_messages m
        join component_assistant.ai_conversations c on c.id = m.conversation_id
        where c.user_id = ${userId}) as messages,
      (select count(*)::int from component_assistant.ai_proposals where user_id = ${userId})
        as proposals,
      (select count(*)::int from component_assistant.ai_user_preferences where user_id = ${userId})
        as preferences,
      (select count(*)::int from component_assistant.ai_upkeep where user_id = ${userId}) as upkeep,
      (select count(*)::int from component_assistant.ai_digests where enabled_by = ${userId})
        as digests,
      (select count(*)::int from public.component_delegations
        where component_id = 'assistant' and user_id = ${userId}) as delegations`
  return row
}

beforeAll(async () => {
  models = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: model.handle })
  server = await startTestServer({
    enable: ["assistant"],
    privateHosts: [`assistant=127.0.0.1:${models.port}`],
  })
  ana = await server.addMember("Ana Admin", "admin")
  mia = await server.addMember("Mia Lund")
  const provider = await json<{ id: string }>(
    await server.fetch("POST", `${BASE}/admin/providers`, server.ownerCookie, {
      kind: "openai_compatible",
      name: "Local",
      baseUrl: `http://127.0.0.1:${models.port}/v1`,
      apiKey: "sk-local-0000",
      chatModel: "local-chat",
      embeddingModel: "",
      embeddingDimensions: 0,
    }),
  )
  await json(
    await server.fetch("PUT", `${BASE}/admin/settings`, server.ownerCookie, {
      enabled: true,
      defaultProviderId: provider.id,
      embeddingProviderId: null,
      allowedRoles: ["owner", "admin", "member"],
      monthlyTokenBudget: null,
      conversationRetentionDays: 90,
      features: {
        assistant: true,
        semantic_search: false,
        summaries: true,
        doc_upkeep: true,
        editor: false,
        chat: false,
        board: false,
      },
      generativeUi: true,
    }),
  )
}, 120_000)

afterAll(async () => {
  await server?.stop()
  models?.stop(true)
})

test("a person's export holds their assistant data; deleting them erases it, also while it is off", async () => {
  const conversation = await converse(ana, "Plans of Ana", "Ana's answer, kept for her")
  await converse(mia, "Plans of Mia", "Mia's answer")
  await server.db.superuser`
    insert into component_assistant.ai_proposals (user_id, conversation_id, command, expires_at)
    values (${ana.person.userId}, ${conversation}, 'create_task', now() + interval '1 day')`
  await json(
    await server.fetch("PATCH", `${BASE}/preferences`, ana.cookie, { generativeUi: false }),
  )
  expect(
    await json(await server.fetch("PUT", `${BASE}/upkeep`, ana.cookie, { enabled: true })),
  ).toEqual({ enabled: true })
  const project = await runAs(
    server.db,
    ana.person.actor,
  )(createProject.execute({ key: "ANA", name: "Ana's project" }))
  expect(
    await json(
      await server.fetch("PUT", `${BASE}/projects/${project.id}/digest`, ana.cookie, {
        enabled: true,
      }),
    ),
  ).toMatchObject({ enabled: true, enabledBy: ana.person.userId })

  const exported = await json<{
    readonly aiConversations?: unknown
    readonly components: ReadonlyArray<{
      readonly componentId: string
      readonly tables: Readonly<Record<string, ReadonlyArray<unknown>>>
    }>
  }>(await server.fetch("GET", "/api/me/export", ana.cookie))
  const assistant = exported.components.find((entry) => entry.componentId === "assistant")
  expect(
    Object.fromEntries(
      Object.entries(assistant?.tables ?? {}).map(([table, rows]) => [table, rows.length]),
    ),
  ).toEqual({
    ai_conversations: 1,
    ai_proposals: 1,
    ai_user_preferences: 1,
    ai_upkeep: 1,
    ai_digests: 1,
  })
  // What was said, through the component's own section, and nothing of Mia's.
  expect(JSON.stringify(exported)).toContain("Ana's answer, kept for her")
  expect(JSON.stringify(exported)).not.toContain("Plans of Mia")

  expect(
    (await server.fetch("POST", "/api/admin/components/assistant/disable", server.ownerCookie))
      .status,
  ).toBe(200)
  await runAs(server.db, server.owner.actor)(deleteMember.execute(ana.person.userId as UserId))

  expect(await keptFor(ana.person.userId)).toEqual({
    conversations: 0,
    messages: 0,
    proposals: 0,
    preferences: 0,
    upkeep: 0,
    digests: 0,
    delegations: 0,
  })
  expect(await keptFor(mia.person.userId)).toMatchObject({ conversations: 1, messages: 2 })
})
