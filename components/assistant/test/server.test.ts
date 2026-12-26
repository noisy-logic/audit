/**
 * The assistant on a real server, bundled beside the calendar: a model server on the own network
 * is reached only at the host and port listed for the assistant in `COMPONENT_PRIVATE_HOSTS`; the
 * calendar's tools arrive through `assistant.tools`, and an accepted proposal makes the event as
 * the assistant for the person, through the calendar's own checks; availability and the person's
 * export go through the server.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { join } from "node:path"
import { eventsOf, scriptedModel } from "./support/model.ts"

setDefaultTimeout(60_000)

const BASE = "/api/components/assistant"
const model = scriptedModel()
let listed: Bun.Server<undefined>
let unlisted: Bun.Server<undefined>
let server: TestServer

const owner = (method: string, path: string, body?: unknown) =>
  server.fetch(method, path, server.ownerCookie, body)

const json = async <A>(response: Response): Promise<A> => {
  const text = await response.text()
  if (!response.ok) throw new Error(`${response.status}: ${text}`)
  return JSON.parse(text) as A
}

const provider = async (port: number) =>
  json<{ id: string }>(
    await owner("POST", `${BASE}/admin/providers`, {
      kind: "openai_compatible",
      name: `Local ${port}`,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: "sk-local-0000",
      chatModel: "local-chat",
      embeddingModel: "local-embed",
      embeddingDimensions: 8,
    }),
  )

beforeAll(async () => {
  listed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: model.handle })
  unlisted = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: model.handle })
  server = await startTestServer({
    components: [join(import.meta.dir, "..")],
    privateHosts: [`assistant=127.0.0.1:${listed.port}`],
  })
  const enabled = await server.fetch(
    "POST",
    "/api/admin/components/calendar/enable",
    server.ownerCookie,
    undefined,
    await server.proof(server.ownerCookie, "components.manage"),
  )
  expect(enabled.status).toBeLessThan(300)
}, 120_000)

afterAll(async () => {
  await server?.stop()
  listed?.stop(true)
  unlisted?.stop(true)
})

test("a model server on the own network is reached only where the operator listed it", async () => {
  const good = await provider(listed.port!)
  const bad = await provider(unlisted.port!)
  const check = async (id: string) =>
    json<{ ok: boolean; message: string }>(
      await owner("POST", `${BASE}/admin/providers/${id}/test`),
    )
  expect(await check(good.id)).toMatchObject({ ok: true, message: "OK" })
  const refused = await check(bad.id)
  expect(refused.ok).toBe(false)
  const before = model.prompts.length
  await check(bad.id)
  expect(model.prompts.length).toBe(before)
  await json(
    await owner("PUT", `${BASE}/admin/settings`, {
      enabled: true,
      defaultProviderId: good.id,
      embeddingProviderId: good.id,
      allowedRoles: ["owner", "admin", "member"],
      monthlyTokenBudget: null,
      conversationRetentionDays: 90,
      features: {
        assistant: true,
        semantic_search: true,
        summaries: true,
        doc_upkeep: true,
        editor: true,
        chat: true,
        board: true,
      },
      generativeUi: true,
    }),
  )
  expect(await json(await owner("GET", `${BASE}/availability`))).toMatchObject({
    available: true,
  })
})

test("the calendar's proposal arrives through assistant.tools and accepting makes the event", async () => {
  const calendar = await json<{ id: string }>(
    await owner("POST", "/api/components/calendar/calendars", { name: "Team", color: "#336699" }),
  )
  model.script.push(
    {
      call: {
        name: "calendar__create_event",
        input: {
          calendarId: calendar.id,
          title: "Planning",
          startsAt: "2027-01-04T09:00:00Z",
          endsAt: "2027-01-04T10:00:00Z",
        },
      },
    },
    { text: "Proposed." },
  )
  const conversation = await json<{ id: string }>(await owner("POST", `${BASE}/conversations`, {}))
  const turn = await owner("POST", `${BASE}/conversations/${conversation.id}/messages`, {
    text: "Plan a meeting",
  })
  expect(turn.status).toBe(200)
  const events = await eventsOf(turn)
  const proposal = events.find((event) => event.type === "proposal")
  expect(proposal, JSON.stringify(events)).toBeDefined()
  const accepted = await json<{ status: string; result: { itemIds: ReadonlyArray<string> } }>(
    await owner("POST", `${BASE}/proposals/${String(proposal?.proposalId)}/accept`),
  )
  expect(accepted.status).toBe("approved")
  const made = await json<ReadonlyArray<{ title: string; eventId: string }>>(
    await owner(
      "GET",
      `/api/components/calendar/events?from=2027-01-04T00:00:00Z&to=2027-01-05T00:00:00Z`,
    ),
  )
  expect(made.map((event) => event.title)).toContain("Planning")
  expect(accepted.result.itemIds).toEqual(made.map((event) => event.eventId))
})

test("the person's export holds their conversations", async () => {
  await json(await owner("POST", `${BASE}/conversations`, { title: "Kept for the export" }))
  const exported = await json<Record<string, unknown>>(await owner("GET", "/api/me/export"))
  expect(JSON.stringify(exported)).toContain("Kept for the export")
})
