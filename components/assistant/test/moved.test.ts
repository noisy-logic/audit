/**
 * Rows as the built-in assistant of v2.1.0 stored them, as the move hands them to the component
 * (same tables, `subjects` empty): a conversation and its proposal naming the calendar's retired
 * tools still load; the old `event.create` proposal is refused with the reason and stays open; the
 * stored `calendar` switch is left out of the settings; the model is never shown the tools that
 * are gone; and an old `list_events` result is redacted once its event cannot be read.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { REDACTED_OUTPUT } from "../src/conversations.ts"
import { call, configure, coreItem, member, makeWorld, type World } from "./support/host.ts"
import { eventsOf } from "./support/model.ts"

let world: World
const mia = member("Mia")
let eventId: string
let conversationId: string
let proposalId: string

beforeAll(async () => {
  world = await makeWorld()
  world.host.people.add(mia)
  await configure(world)
  // The `calendar` switch v2.1.0 kept among the features.
  await world.host.sql`
    update ai_settings set features = features || '{"calendar": true}'::jsonb where id = 1`
  const calendarId = await coreItem(world, {
    type: "calendar",
    title: "Team rituals",
    text: "",
    createdBy: world.owner.id,
  })
  eventId = await coreItem(world, {
    type: "event",
    title: "Quarterly retro",
    text: "",
    createdBy: world.owner.id,
  })
  conversationId = crypto.randomUUID()
  await world.host.sql`
    insert into ai_conversations (id, user_id, title) values (${conversationId}, ${mia.id}, 'My week')`
  proposalId = crypto.randomUUID()
  await world.host.sql`
    insert into ai_proposals (id, user_id, conversation_id, command, input, preview, status, expires_at)
    values (${proposalId}, ${mia.id}, ${conversationId}, 'event.create',
      ${{ calendarId, title: "Planning" }}, ${{ summary: 'Create event "Planning"', fields: [] }},
      'pending', now() + interval '1 day')`
  const messages: ReadonlyArray<readonly [string, unknown]> = [
    ["user", [{ type: "text", text: "What is on this week?" }]],
    [
      "assistant",
      [{ type: "tool-call", callId: "call-1", name: "list_events", input: { from: "2027-03-01" } }],
    ],
    [
      "tool",
      [
        {
          type: "tool-result",
          callId: "call-1",
          name: "list_events",
          output: [{ eventId, calendarId, title: "Quarterly retro" }],
        },
      ],
    ],
    ["assistant", [{ type: "text", text: "You have the Quarterly retro on Wednesday." }]],
    ["user", [{ type: "text", text: "Add a planning meeting on Tuesday." }]],
    [
      "assistant",
      [{ type: "tool-call", callId: "call-2", name: "create_event", input: { calendarId } }],
    ],
    [
      "tool",
      [
        {
          type: "tool-result",
          callId: "call-2",
          name: "create_event",
          output: { proposalId, status: "pending" },
        },
      ],
    ],
    ["assistant", [{ type: "text", text: "I proposed it; approve it to add it." }]],
  ]
  for (const [index, [role, parts]] of messages.entries()) {
    await world.host.sql`
      insert into ai_messages (id, conversation_id, role, parts, created_at)
      values (${crypto.randomUUID()}, ${conversationId}, ${role}, ${parts as never},
        now() - make_interval(secs => ${60 - index}))`
  }
})

afterAll(async () => {
  await world.stop()
  await world.host.close()
})

type Stored = ReadonlyArray<{
  role: string
  parts: ReadonlyArray<{ type: string; name?: string; output?: unknown }>
}>

const view = async () =>
  (
    (await call(world, mia, "GET", `/conversations/${conversationId}`)).body as {
      messages: Stored
    }
  ).messages

describe("what v2.1.0 stored for the calendar", () => {
  test("the conversation and its proposal load, the old tool calls included", async () => {
    const messages = await view()
    expect(messages).toHaveLength(8)
    expect(
      messages.flatMap((message) =>
        message.parts.flatMap((part) => (part.type === "tool-call" ? [part.name] : [])),
      ),
    ).toEqual(["list_events", "create_event"])
    expect(JSON.stringify(messages)).toContain("Quarterly retro")
    expect(
      (await call(world, mia, "GET", `/proposals?conversationId=${conversationId}`)).body,
    ).toEqual([
      expect.objectContaining({ id: proposalId, command: "event.create", status: "pending" }),
    ])
  })

  test("accepting the event proposal is refused with the reason, and it stays open", async () => {
    const refused = await call(world, mia, "POST", `/proposals/${proposalId}/accept`)
    expect(refused).toMatchObject({
      status: 409,
      body: { error: { message: expect.stringContaining("no longer there") } },
    })
    const [row] = await world.host.sql`select status from ai_proposals where id = ${proposalId}`
    expect(row).toEqual({ status: "pending" })
  })

  test("the stored calendar switch is left out of the settings", async () => {
    const settings = (await call(world, world.owner, "GET", "/admin/settings")).body as {
      features: Record<string, boolean>
    }
    expect(Object.keys(settings.features).toSorted()).toEqual([
      "assistant",
      "board",
      "chat",
      "doc_upkeep",
      "editor",
      "semantic_search",
      "summaries",
    ])
  })

  test("the model is not told about the tools that are gone", async () => {
    world.model.script.push({ text: "ok" })
    const before = world.model.prompts.length
    const response = await world.host.call(
      mia,
      "POST",
      `/conversations/${conversationId}/messages`,
      {
        body: { text: "And next week?" },
      },
    )
    await eventsOf(response)
    expect(world.model.prompts).toHaveLength(before + 1)
    const prompt = world.model.prompts.at(-1)!
    // What was said stays; the calls of the tools that are gone, and their results, do not.
    expect(prompt).toContain("You have the Quarterly retro on Wednesday.")
    expect(prompt).toContain("I proposed it; approve it to add it.")
    expect(prompt).not.toContain("list_events")
    expect(prompt).not.toContain("create_event")
    expect(prompt).not.toContain(eventId)
  })

  test("an old list_events result is redacted once the event cannot be read", async () => {
    world.host.itemStore.get(eventId)!.restricted = true
    const results = (await view()).flatMap((message) =>
      message.parts.filter((part) => part.type === "tool-result" && part.name === "list_events"),
    )
    expect(results).toEqual([expect.objectContaining({ output: REDACTED_OUTPUT })])
  })
})
