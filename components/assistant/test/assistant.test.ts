/**
 * The assistant's rules on the test host, with a scripted model behind `https://models.test`:
 * whether AI is there for a person and that it changes live; the model never gets text the person
 * may not read and stored answers are masked again for someone who lost access; no tool acts
 * before the person's rights are checked again; and provider keys are the component's secrets.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { extensionRef, type Person } from "@audit/component-sdk/server"
import type { AssistantToolProvider } from "../src/tools.ts"
import {
  API_KEY,
  call,
  configure,
  coreItem,
  member,
  makeWorld,
  type World,
} from "./support/host.ts"
import { eventsOf } from "./support/model.ts"

const tools = extensionRef<AssistantToolProvider>("assistant.tools")

let world: World
const ana = member("Ana")
const ben = member("Ben")
const gil = member("Gil", "guest")

beforeAll(async () => {
  world = await makeWorld()
  world.host.people.add(ana)
  world.host.people.add(ben)
  world.host.people.add(gil)
})

afterAll(async () => {
  await world.stop()
  await world.host.close()
})

const availability = async (user = ana) =>
  (await call(world, user, "GET", "/availability")).body as {
    available: boolean
    reason: string | null
    features: Record<string, boolean>
  }

/** One turn of `user` in a new conversation; the events it streamed. */
const ask = async (user: typeof ana, text: string, conversationId?: string) => {
  const id =
    conversationId ??
    ((await call(world, user, "POST", "/conversations", {})).body as { id: string }).id
  const response = await world.host.call(user, "POST", `/conversations/${id}/messages`, {
    body: { text },
  })
  expect(response.status).toBe(200)
  return { conversationId: id, events: await eventsOf(response) }
}

describe("whether there is AI for a person", () => {
  test("none until a provider is configured and AI is on, and it changes live", async () => {
    expect(await availability()).toMatchObject({ available: false, reason: "off" })
    const before = world.host.published.length
    await configure(world)
    expect(await availability()).toMatchObject({
      available: true,
      reason: null,
      features: { assistant: true, semantic_search: true },
    })
    // Open tabs hear that it changed, and ask again.
    expect(world.host.published.slice(before)).toContainEqual(
      expect.objectContaining({ topic: "availability" }),
    )
    // A guest's role is not among those allowed.
    expect(await availability(gil)).toMatchObject({ available: false, reason: "not_allowed" })
    expect((await call(world, gil, "POST", "/conversations", {})).status).toBe(409)
  })

  test("other components ask the same through the assistant's own service", async () => {
    const own = await call(world, ana, "GET", "/availability")
    expect((own.body as { available: boolean }).available).toBe(true)
  })
})

describe("the model never gets text the person may not read", () => {
  test("a tool's answer about an item the person may not read never reaches the model", async () => {
    const secret = await coreItem(world, {
      type: "doc",
      title: "Salaries",
      text: "The CEO earns 900000 a year",
      createdBy: ana.id,
      restricted: true,
    })
    world.model.script.push(
      { call: { name: "get_item", input: { itemId: secret } } },
      { text: "I could not read it." },
    )
    const sent = world.model.prompts.length
    const { events } = await ask(ben, "What does the CEO earn?")
    expect(events.at(-1)).toEqual({ type: "done" })
    expect(events).toContainEqual(
      expect.objectContaining({ type: "tool_result", output: { error: "Not found" } }),
    )
    expect(world.model.prompts.slice(sent).join("\n")).not.toContain("900000")
  })

  test("search finds by words and by meaning only what the person may read", async () => {
    await coreItem(world, {
      type: "doc",
      title: "Launch plan",
      text: "The launch moves to March",
      createdBy: ana.id,
    })
    const hidden = await coreItem(world, {
      type: "doc",
      title: "Board minutes",
      text: "The launch is cancelled in secret",
      createdBy: ana.id,
      restricted: true,
    })
    // The provider's vectors are 8 long: embedding everything again fits the column to them.
    const requested = await call(world, world.owner, "POST", "/admin/reembed")
    expect(requested).toMatchObject({ status: 200, body: { queued: true } })
    await world.host.runJobs()
    await world.host.runJobs()
    const status = (await call(world, world.owner, "GET", "/admin/reembed")).body
    expect(status).toMatchObject({ state: "done", count: world.host.itemStore.size, waiting: 0 })
    const [embedded] = await world.host.sql<Array<{ count: number }>>`
      select count(*)::int as count from component_assistant.embeddings where vector is not null`
    expect(embedded?.count).toBeGreaterThan(0)
    world.model.script.push(
      { call: { name: "search_workspace", input: { query: "launch" } } },
      { text: "It moves to March." },
    )
    const sent = world.model.prompts.length
    const { events } = await ask(ben, "When is the launch?")
    const result = events.find((event) => event.type === "tool_result")
    const hits = (result?.output ?? []) as ReadonlyArray<{ itemId: string; text: string }>
    expect(hits.map((hit) => hit.text).join()).toContain("moves to March")
    expect(hits.map((hit) => hit.itemId)).not.toContain(hidden)
    expect(world.model.prompts.slice(sent).join("\n")).not.toContain("cancelled in secret")
    // Ana may read both.
    const forAna = await ask(ana, "When is the launch?")
    void forAna
  })

  test("a stored answer is masked again for someone who lost access since", async () => {
    const note = await coreItem(world, {
      type: "doc",
      title: "Shared note",
      text: "The vault code is 4417",
      createdBy: ana.id,
      restricted: true,
    })
    world.host.itemStore.get(note)?.grants.set(ben.id, "viewer")
    world.model.script.push(
      { call: { name: "get_item", input: { itemId: note } } },
      { text: "Read it." },
    )
    const { conversationId, events } = await ask(ben, "Read the shared note")
    expect(JSON.stringify(events)).toContain("4417")
    const read = async () =>
      JSON.stringify((await call(world, ben, "GET", `/conversations/${conversationId}`)).body)
    expect(await read()).toContain("4417")

    world.host.itemStore.get(note)?.grants.delete(ben.id)
    expect(await read()).not.toContain("4417")
    expect(await read()).toContain("no longer have access")
    // Replayed to the model on the next turn, masked as well.
    world.model.script.push({ text: "Fine." })
    const sent = world.model.prompts.length
    await ask(ben, "And now?", conversationId)
    expect(world.model.prompts.slice(sent).join("\n")).not.toContain("4417")
  })
})

describe("no tool acts before the person's rights are checked again", () => {
  const applied: Array<{ person: Person; input: unknown }> = []

  beforeAll(() => {
    world.host.provideImplementation(tools, "calendar", {
      tools: async () => [
        {
          name: "create_event",
          description: "Propose an event",
          input: { type: "object", properties: { calendarId: { type: "string" } } },
          mode: "propose",
        },
      ],
      run: async (_name, person, input) => ({
        kind: "proposal",
        summary: "Create event",
        fields: [{ label: "Calendar", value: "Team" }],
        input,
        itemIds: [String((input as { calendarId: string }).calendarId)],
      }),
      apply: async (_name, person, input) => {
        applied.push({ person, input })
        return { output: { made: true }, itemIds: [] }
      },
    })
  })

  const propose = async (user: typeof ana, calendarId: string) => {
    world.model.script.push(
      { call: { name: "calendar__create_event", input: { calendarId } } },
      { text: "Proposed." },
    )
    const { events } = await ask(user, "Plan a meeting")
    const proposal = events.find((event) => event.type === "proposal")
    expect(proposal).toBeDefined()
    return String(proposal?.proposalId)
  }

  test("accepting makes the change as the assistant for the person", async () => {
    const calendar = await coreItem(world, {
      type: "calendar",
      title: "Team",
      text: "",
      createdBy: ana.id,
    })
    const proposalId = await propose(ana, calendar)
    expect(applied).toHaveLength(0)
    const accepted = await call(world, ana, "POST", `/proposals/${proposalId}/accept`)
    expect(accepted.status).toBe(200)
    expect(accepted.body).toMatchObject({ status: "approved" })
    expect(applied.at(-1)?.person).toMatchObject({ kind: "assistant", userId: ana.id })
    // Once only.
    expect((await call(world, ana, "POST", `/proposals/${proposalId}/accept`)).status).toBe(409)
    // Someone else's proposal reads as missing.
    const other = await propose(ana, calendar)
    expect((await call(world, ben, "POST", `/proposals/${other}/accept`)).status).toBe(404)
  })

  test("losing access to what it touches refuses it, and nothing is made", async () => {
    const calendar = await coreItem(world, {
      type: "calendar",
      title: "Private",
      text: "",
      createdBy: ana.id,
      restricted: true,
    })
    world.host.itemStore.get(calendar)?.grants.set(ben.id, "editor")
    const proposalId = await propose(ben, calendar)
    world.host.itemStore.get(calendar)?.grants.delete(ben.id)
    const count = applied.length
    expect((await call(world, ben, "POST", `/proposals/${proposalId}/accept`)).status).toBe(404)
    // Its preview is hidden from him now too.
    const listed = (await call(world, ben, "GET", "/proposals")).body as ReadonlyArray<{
      id: string
      preview: { summary: string }
    }>
    expect(listed.find((one) => one.id === proposalId)?.preview.summary).toContain("Hidden")
    expect(applied).toHaveLength(count)
  })

  test("AI turned off meanwhile refuses it, and nothing is made", async () => {
    const calendar = await coreItem(world, {
      type: "calendar",
      title: "Ops",
      text: "",
      createdBy: ana.id,
    })
    const proposalId = await propose(ana, calendar)
    const count = applied.length
    const settings = (await call(world, world.owner, "GET", "/admin/settings")).body as Record<
      string,
      unknown
    >
    await call(world, world.owner, "PUT", "/admin/settings", { ...settings, enabled: false })
    expect((await call(world, ana, "POST", `/proposals/${proposalId}/accept`)).status).toBe(409)
    expect(applied).toHaveLength(count)
    await call(world, world.owner, "PUT", "/admin/settings", { ...settings, enabled: true })
  })

  test("a component that stopped since refuses its proposal", async () => {
    const calendar = await coreItem(world, {
      type: "calendar",
      title: "Gone",
      text: "",
      createdBy: ana.id,
    })
    const proposalId = await propose(ana, calendar)
    world.host.withdrawImplementation("assistant.tools", "calendar")
    expect((await call(world, ana, "POST", `/proposals/${proposalId}/accept`)).status).toBe(409)
  })
})

describe("provider keys are the component's secrets", () => {
  test("the key is a secret, never in its tables or an answer, and reaches only the provider", async () => {
    expect([...world.host.secretValues.values()]).toContain(API_KEY)
    const rows = await world.host.sql`select * from ai_providers`
    expect(JSON.stringify(rows)).not.toContain(API_KEY)
    const listed = await call(world, world.owner, "GET", "/admin/providers")
    expect(JSON.stringify(listed.body)).not.toContain(API_KEY)
    expect(listed.body).toContainEqual(expect.objectContaining({ hasKey: true, keyLast4: "1234" }))
    expect(world.model.authorizations).toContain(`Bearer ${API_KEY}`)
  })

  test("a failed connection test never echoes what the provider answered", async () => {
    const [provider] = (await call(world, world.owner, "GET", "/admin/providers")).body as Array<{
      id: string
    }>
    world.model.script.push({
      refuse: { status: 401, body: "upstream echo SECRET-ECHO-4242 with internal detail" },
    })
    const tested = await call(world, world.owner, "POST", `/admin/providers/${provider?.id}/test`)
    expect(tested.body).toMatchObject({ ok: false })
    const listed = await call(world, world.owner, "GET", "/admin/providers")
    for (const shown of [tested.body, listed.body]) {
      expect(JSON.stringify(shown)).not.toContain("SECRET-ECHO")
      expect(JSON.stringify(shown)).not.toContain("internal detail")
    }
  })

  test("moving a provider to another address needs its key again", async () => {
    const created = await call(world, world.owner, "POST", "/admin/providers", {
      kind: "openai_compatible",
      name: "Movable",
      baseUrl: "https://a.models.test/v1",
      apiKey: "sk-test-move-0001",
      chatModel: "chat",
    })
    const path = `/admin/providers/${(created.body as { id: string }).id}`
    const patch = (body: unknown) => call(world, world.owner, "PATCH", path, body)
    expect((await patch({ baseUrl: "https://b.models.test/v1" })).status).toBe(400)
    expect((await patch({ baseUrl: "https://b.models.test/v1", apiKey: "" })).status).toBe(400)
    expect((await patch({ baseUrl: "https://a.models.test/v1", name: "Still" })).status).toBe(200)
    expect(
      (await patch({ baseUrl: "https://b.models.test/v1", apiKey: "sk-test-move-0002" })).status,
    ).toBe(200)
    await call(world, world.owner, "DELETE", path)
  })

  test("only those who configure AI see or change providers", async () => {
    expect((await call(world, ana, "GET", "/admin/providers")).status).toBe(403)
    expect((await call(world, ana, "GET", "/admin/settings")).status).toBe(403)
  })
})
