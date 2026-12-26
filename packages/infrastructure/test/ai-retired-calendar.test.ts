/**
 * What the assistant had for the calendar before it became a component (`list_events`,
 * `create_event`, the `event.create` proposal and the `calendar` switch), in rows as v2.1.0 wrote
 * them: conversations and proposals naming them still load, an open calendar proposal is refused
 * with the reason and stays open, an old `list_events` result is redacted by the same rule as any
 * read tool's, and the model is never shown the tools that are gone.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { chatTurn } from "@audit/application/ai/assistant"
import { conversationDetail } from "@audit/application/ai/conversations"
import { REDACTED_OUTPUT } from "@audit/application/ai/history"
import { AiModels, type AiModelsShape } from "@audit/application/ai/models"
import { approveProposal, listProposals } from "@audit/application/ai/proposals"
import { readAiSettings } from "@audit/application/ai/settings"
import { allTools } from "@audit/application/ai/tools"
import { CurrentActor } from "@audit/domain/actor"
import type { AiConversationId } from "@audit/domain/ai/ids"
import type { EntityId } from "@audit/domain/ids"
import { fakeEmbeddingModel } from "@audit/infrastructure/ai/fake"
import { calendarEvent, personalCalendar, uninvite } from "@audit/testkit/calendar-items"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Effect, Exit, Layer, Stream } from "effect"
import * as LanguageModel from "effect/ai/LanguageModel"
import type * as Response from "effect/ai/Response"

const DIMS = 1536

let database: TestDatabase
let owner: Person
let mia: Person
let calendarId: EntityId
let eventId: EntityId
let conversationId: string
let proposalId: string

const sayText = (text: string): ReadonlyArray<Response.StreamPartEncoded> =>
  [
    { type: "text-start", id: "t" },
    { type: "text-delta", id: "t", delta: text },
    { type: "text-end", id: "t" },
    {
      type: "finish",
      reason: "stop",
      usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } },
    },
  ] as unknown as ReadonlyArray<Response.StreamPartEncoded>

/** A model that answers "ok" and keeps every prompt it was sent, with the tools it was offered. */
const capturing = (prompts: Array<string>): AiModelsShape => ({
  language: () =>
    Layer.effect(
      LanguageModel.LanguageModel,
      LanguageModel.make({
        generateText: () => Effect.die("not used"),
        streamText: (options) =>
          Stream.suspend(() => {
            prompts.push(JSON.stringify(options.prompt))
            return Stream.fromIterable(sayText("ok"))
          }),
      }),
    ),
  embedding: () => fakeEmbeddingModel({ dimensions: DIMS }),
})

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  mia = await addPerson(database, owner, "Mia", "member")
  calendarId = await personalCalendar(database, owner, "Team rituals")
  eventId = await calendarEvent(database, owner, calendarId, "Quarterly retro", [mia])

  // The workspace's AI as v2.1.0 stored it, with its `calendar` switch.
  const [provider] = await database.superuser<{ id: string }[]>`
    insert into ai_providers (kind, name, chat_model, embedding_model, embedding_dimensions)
    values ('openai', 'Test', 'chat-test', 'embed-test', ${DIMS}) returning id`
  await database.superuser`
    insert into ai_settings (id, enabled, default_provider_id, embedding_provider_id, allowed_roles, features)
    values (1, true, ${provider!.id}, ${provider!.id}, '{owner,admin,member}', ${{
      assistant: true,
      semantic_search: true,
      summaries: true,
      doc_upkeep: true,
      editor: true,
      chat: true,
      board: true,
      calendar: true,
    }})
    on conflict (id) do update set enabled = excluded.enabled,
      default_provider_id = excluded.default_provider_id,
      embedding_provider_id = excluded.embedding_provider_id,
      allowed_roles = excluded.allowed_roles, features = excluded.features`

  // Mia asked for her week, then for a new event: a `list_events` call and its result, and a
  // `create_event` call that left a pending `event.create` proposal.
  const [conversation] = await database.superuser<{ id: string }[]>`
    insert into ai_conversations (user_id, title) values (${mia.userId}, 'My week') returning id`
  conversationId = conversation!.id
  const [proposal] = await database.superuser<{ id: string }[]>`
    insert into ai_proposals (user_id, conversation_id, command, input, preview, status, expires_at)
    values (${mia.userId}, ${conversationId}, 'event.create', ${{
      calendarId,
      title: "Planning",
      startsAt: "2027-03-02T10:00:00.000Z",
      endsAt: "2027-03-02T11:00:00.000Z",
      allDay: false,
      timezone: "UTC",
      rrule: null,
      location: "",
      description: null,
      attendees: [],
      reminders: [],
    }}, ${{
      summary: 'Create event "Planning"',
      fields: [
        { label: "Calendar", value: "Team rituals" },
        { label: "Title", value: "Planning" },
        { label: "Starts", value: "2027-03-02T10:00:00.000Z" },
        { label: "Ends", value: "2027-03-02T11:00:00.000Z" },
      ],
    }}, 'pending', now() + interval '1 day')
    returning id`
  proposalId = proposal!.id
  const messages: ReadonlyArray<readonly [string, unknown]> = [
    ["user", [{ type: "text", text: "What is on this week?" }]],
    [
      "assistant",
      [
        {
          type: "tool-call",
          callId: "call-1",
          name: "list_events",
          input: { from: "2027-03-01T00:00:00Z", to: "2027-03-08T00:00:00Z" },
        },
      ],
    ],
    [
      "tool",
      [
        {
          type: "tool-result",
          callId: "call-1",
          name: "list_events",
          output: [
            {
              eventId,
              calendarId,
              title: "Quarterly retro",
              startsAt: "2027-03-03T15:00:00.000Z",
              endsAt: "2027-03-03T16:00:00.000Z",
            },
          ],
        },
      ],
    ],
    ["assistant", [{ type: "text", text: "You have the Quarterly retro on Wednesday." }]],
    ["user", [{ type: "text", text: "Add a planning meeting on Tuesday." }]],
    [
      "assistant",
      [
        {
          type: "tool-call",
          callId: "call-2",
          name: "create_event",
          input: {
            calendarId,
            title: "Planning",
            startsAt: "2027-03-02T10:00:00Z",
            endsAt: "2027-03-02T11:00:00Z",
          },
        },
      ],
    ],
    [
      "tool",
      [
        {
          type: "tool-result",
          callId: "call-2",
          name: "create_event",
          output: { proposalId, status: "pending", result: null },
        },
      ],
    ],
    [
      "assistant",
      [
        { type: "proposal", proposalId },
        { type: "text", text: "I proposed it; approve it to add it." },
      ],
    ],
  ]
  for (const [index, [role, parts]] of messages.entries()) {
    await database.superuser`
      insert into ai_messages (conversation_id, role, parts, created_at)
      values (${conversationId}, ${role}, ${parts}, now() - ${`${60 - index} seconds`}::interval)`
  }
}, 60_000)

afterAll(() => database.drop())

describe("what v2.1.0 stored for the calendar", () => {
  test("the conversation and its proposal load, the old tool calls included", async () => {
    const detail = await runAs(
      database,
      mia.actor,
    )(conversationDetail(conversationId as AiConversationId))
    expect(detail.messages).toHaveLength(8)
    const tools = detail.messages.flatMap((message) =>
      message.parts.flatMap((part) => (part._tag === "tool-call" ? [part.name] : [])),
    )
    expect(tools).toEqual(["list_events", "create_event"])
    expect(JSON.stringify(detail)).toContain("Quarterly retro")

    const proposals = await runAs(
      database,
      mia.actor,
    )(listProposals(conversationId as AiConversationId))
    expect(proposals).toEqual([
      expect.objectContaining({ id: proposalId, command: "event.create", status: "pending" }),
    ])
  })

  test("accepting the event proposal is refused with the reason, and it stays open", async () => {
    const exit = await exitAs(database, mia.actor)(approveProposal.execute({ proposalId }))
    expect(Exit.isFailure(exit)).toBe(true)
    if (!Exit.isFailure(exit)) return
    const error = Cause.squash(exit.cause) as { _tag?: string; message?: string }
    expect(error._tag).toBe("ValidationError")
    expect(error.message).toContain("can no longer create calendar events")
    const [row] = await database.superuser`select status from ai_proposals where id = ${proposalId}`
    expect(row).toEqual({ status: "pending" })
    const [events] = await database.superuser`
      select count(*)::int as n from entities where type = 'event' and title = 'Planning'`
    expect(events).toEqual({ n: 0 })
  })

  test("the stored calendar switch is left out of the settings", async () => {
    const settings = await runAs(database, owner.actor)(readAiSettings)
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
    expect(allTools.map((tool) => tool.name)).not.toContain("list_events")
    expect(allTools.map((tool) => tool.name)).not.toContain("create_event")
    const prompts: Array<string> = []
    await database.runtime.runPromise(
      chatTurn({ conversationId: conversationId as AiConversationId, text: "And next week?" }).pipe(
        Stream.runCollect,
        Effect.provideService(CurrentActor, mia.actor),
        Effect.provideService(AiModels, capturing(prompts)),
      ),
    )
    expect(prompts).toHaveLength(1)
    const prompt = prompts[0]!
    // What was said stays; the calls of the tools that are gone, and their results, do not.
    expect(prompt).toContain("You have the Quarterly retro on Wednesday.")
    expect(prompt).toContain("I proposed it; approve it to add it.")
    expect(prompt).not.toContain("list_events")
    expect(prompt).not.toContain("create_event")
    expect(prompt).not.toContain(eventId)
  })

  test("an old list_events result is redacted once the event cannot be read", async () => {
    // Mia is taken off the event she was invited to.
    await uninvite(database, eventId, mia)
    const detail = await runAs(
      database,
      mia.actor,
    )(conversationDetail(conversationId as AiConversationId))
    const results = detail.messages.flatMap((message) =>
      message.parts.filter((part) => part._tag === "tool-result" && part.name === "list_events"),
    )
    expect(results).toEqual([expect.objectContaining({ output: REDACTED_OUTPUT })])
  })
})
