/**
 * Generated blocks in assistant answers: the workspace and personal switches, the instructions
 * sent only when both are on, the text version everyone else reads, and links that keep working
 * from a block into a document.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { runAiAction } from "@audit/application/ai/actions"
import { chatTurn } from "@audit/application/ai/assistant"
import {
  aiPreferences,
  aiStatus,
  conversationDetail,
  createConversation,
  updatePreferences,
} from "@audit/application/ai/conversations"
import { AiModels, type AiModelsShape } from "@audit/application/ai/models"
import { importDoc } from "@audit/application/docs/commands"
import { buildPersonalExport } from "@audit/application/people/export"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { backlinks } from "@audit/application/references"
import { type Actor, CurrentActor } from "@audit/domain/actor"
import type { AiMessage } from "@audit/domain/ai/schema"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { DocId, EntityId } from "@audit/domain/ids"
import type { AiConversationId } from "@audit/domain/ai/ids"
import { aiProposals, aiProviders, aiSettings, boardColumns } from "@audit/db/schema"
import { GENERATIVE_UI_INSTRUCTIONS } from "@audit/genui/prompt"
import { inspectProgram } from "@audit/genui/program"
import { splitAnswer } from "@audit/genui/segments"
import { textVersion } from "@audit/genui/text"
import { Db } from "@audit/infrastructure/database"
import { fakeEmbeddingModel } from "@audit/infrastructure/ai/fake"
import { makeTestDatabase, type TestDatabase, type TestServices } from "@audit/testkit/database"
import { addPerson, exitAs, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { eq } from "drizzle-orm"
import { Cause, Effect, Exit, Layer, Stream } from "effect"
import * as LanguageModel from "effect/ai/LanguageModel"
import type * as Response from "effect/ai/Response"

const FEATURES = {
  assistant: true,
  semantic_search: true,
  summaries: true,
  doc_upkeep: true,
  editor: true,
  chat: true,
  board: true,
  calendar: true,
}

const MARKER = "# Generated blocks"

/** An answer with prose, a table whose cell links a doc by name, a chart and a button. */
const ANSWER = [
  "Here is where the roadmap stands.",
  "",
  "```openui-lang",
  "root = Stack([table, chart, next])",
  'table = Table(["Doc", "Open"], [["[[Roadmap]]", 3]])',
  'chart = BarChart("Open items", ["Roadmap"], [Series("Open", [3])])',
  'next = Buttons([Button("Show the goals", @ToAssistant("What are the roadmap goals?"))])',
  "```",
].join("\n")

let database: TestDatabase
let owner: Person
let member: Person
let roadmapId: DocId
let columnId: string

const spaceId = WORKSPACE_SPACE_ID as EntityId

type Part = Response.StreamPartEncoded

const finish = {
  type: "finish",
  reason: "stop",
  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
} as unknown as Part

const textParts = (text: string): ReadonlyArray<Part> => [
  { type: "text-start", id: "t" } as unknown as Part,
  { type: "text-delta", id: "t", delta: text } as unknown as Part,
  { type: "text-end", id: "t" } as unknown as Part,
  finish,
]

/**
 * A model answering each call with the next scripted response and recording every prompt it was
 * sent. A response is either text or one tool call.
 */
const recording = (
  replies: ReadonlyArray<string | { readonly tool: string; readonly params: unknown }>,
) => {
  const prompts: Array<string> = []
  const next = (prompt: unknown) => {
    prompts.push(JSON.stringify(prompt))
    return replies[Math.min(prompts.length - 1, replies.length - 1)] ?? ""
  }
  const layer = Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: (options) =>
        Effect.sync(() => {
          const reply = next(options.prompt)
          return [{ type: "text", text: typeof reply === "string" ? reply : "" }, finish] as never
        }),
      streamText: (options) =>
        Stream.suspend(() => {
          const reply = next(options.prompt)
          return Stream.fromIterable(
            typeof reply === "string"
              ? textParts(reply)
              : [
                  {
                    type: "tool-call",
                    id: Bun.randomUUIDv7(),
                    name: reply.tool,
                    params: reply.params,
                  } as unknown as Part,
                  { ...finish, reason: "tool-calls" } as unknown as Part,
                ],
          )
        }),
    }),
  )
  const models: AiModelsShape = {
    language: () => layer,
    embedding: () => fakeEmbeddingModel({ dimensions: 1536 }),
  }
  return { prompts, models }
}

const runWith = <A, E>(
  actor: Actor,
  models: AiModelsShape,
  effect: Effect.Effect<A, E, TestServices | CurrentActor | AiModels>,
) =>
  database.runtime.runPromise(
    effect.pipe(
      Effect.provideService(CurrentActor, actor),
      Effect.provideService(AiModels, models),
    ),
  )

const turn = async (actor: Actor, models: AiModelsShape, text = "How is the roadmap?") => {
  const conversation = await runAs(database, actor)(createConversation.execute({ title: "Gen" }))
  const conversationId = conversation.id as AiConversationId
  await runWith(actor, models, chatTurn({ conversationId, text }).pipe(Stream.runCollect))
  return conversationId
}

const answerText = (messages: ReadonlyArray<AiMessage>) =>
  messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) =>
      message.parts.flatMap((part) => (part._tag === "text" ? [part.text] : [])),
    )
    .join("\n")

const setWorkspace = (generativeUi: boolean) =>
  runAs(
    database,
    owner.actor,
  )(
    Effect.gen(function* () {
      const db = yield* Db
      yield* db
        .update(aiSettings)
        .set({ generativeUi })
        .where(eq(aiSettings.id, 1))
        .pipe(Effect.orDie)
    }),
  )

/** Sets a person's own switch; with the workspace off only turning it off is possible. */
const setPersonal = async (person: Person, generativeUi: boolean) => {
  await setWorkspace(true)
  await runAs(database, person.actor)(updatePreferences.execute({ generativeUi }))
}

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Mia Lund", "member")
  await runAs(
    database,
    owner.actor,
  )(
    Effect.gen(function* () {
      const db = yield* Db
      const [provider] = yield* db
        .insert(aiProviders)
        .values({ kind: "openai", name: "Test", chatModel: "chat-test" })
        .returning({ id: aiProviders.id })
        .pipe(Effect.orDie)
      yield* db
        .insert(aiSettings)
        .values({
          id: 1,
          enabled: true,
          defaultProviderId: provider!.id,
          allowedRoles: ["owner", "admin", "member", "guest"],
          features: FEATURES,
        })
        .onConflictDoNothing()
        .pipe(Effect.orDie)
    }),
  )
  roadmapId = (
    await runAs(
      database,
      owner.actor,
    )(importDoc.execute({ parentId: spaceId, title: "Roadmap", markdown: "# Goals\n\nShip it." }))
  ).id as DocId
  const project = await runAs(
    database,
    owner.actor,
  )(createProject.execute({ key: "GEN", name: "Generated", visibility: "workspace" }))
  const boardId = (await runAs(database, owner.actor)(defaultBoardId(project.id as never)))!
  columnId = await runAs(
    database,
    owner.actor,
  )(
    Effect.gen(function* () {
      const db = yield* Db
      const [column] = yield* db
        .select({ id: boardColumns.id })
        .from(boardColumns)
        .where(eq(boardColumns.boardId, boardId))
        .limit(1)
        .pipe(Effect.orDie)
      return column!.id
    }),
  )
}, 60_000)

afterAll(() => database.drop())

describe("the switches", () => {
  test("generated answers are on by default, for the workspace and for each person", async () => {
    const status = await runAs(database, member.actor)(aiStatus)
    expect(status).toMatchObject({ generativeUi: true, generativeUiWorkspace: true })
    expect(await runAs(database, member.actor)(aiPreferences)).toEqual({
      autoApproveTools: [],
      generativeUi: true,
    })
  })

  for (const workspace of [true, false]) {
    for (const personal of [true, false]) {
      test(`workspace ${workspace ? "on" : "off"}, person ${personal ? "on" : "off"}: instructions ${workspace && personal ? "sent" : "absent"}`, async () => {
        await setPersonal(member, personal)
        await setWorkspace(workspace)
        const effective = workspace && personal
        const status = await runAs(database, member.actor)(aiStatus)
        expect(status.generativeUi).toBe(effective)
        expect(status.generativeUiWorkspace).toBe(workspace)

        const chat = recording(["Plain answer."])
        await turn(member.actor, chat.models)
        expect(chat.prompts).toHaveLength(1)
        expect(chat.prompts[0]!.includes(MARKER)).toBe(effective)
        expect(chat.prompts[0]!.includes("openui-lang")).toBe(effective)

        // Summaries take the instructions too; text that is inserted never does.
        const summary = recording(["Summary."])
        await runWith(
          member.actor,
          summary.models,
          runAiAction({
            surface: "editor",
            action: "summarize",
            docId: roadmapId,
            selection: "Ship it.",
          }),
        )
        await runWith(
          member.actor,
          summary.models,
          runAiAction({
            surface: "editor",
            action: "rewrite",
            docId: roadmapId,
            selection: "Ship it.",
          }),
        )
        expect(summary.prompts.map((prompt) => prompt.includes(MARKER))).toEqual([effective, false])
      })
    }
  }

  test("with the workspace off, nobody can turn their own switch on; turning it off still works", async () => {
    await setPersonal(member, false)
    await setWorkspace(false)
    const refused = await exitAs(
      database,
      member.actor,
    )(updatePreferences.execute({ generativeUi: true }))
    expect(Exit.isFailure(refused)).toBe(true)
    if (Exit.isFailure(refused))
      expect(Cause.squash(refused.cause)).toMatchObject({ _tag: "Forbidden" })
    expect((await runAs(database, member.actor)(aiPreferences)).generativeUi).toBe(false)
    // Other preferences still save, and an explicit off is accepted.
    await runAs(
      database,
      owner.actor,
    )(updatePreferences.execute({ generativeUi: false, autoApproveTools: [] }))
    expect((await runAs(database, owner.actor)(aiPreferences)).generativeUi).toBe(false)
    await setPersonal(owner, true)
    await setPersonal(member, true)
  })
})

describe("answers", () => {
  test("a block keeps its links live: the doc named in a cell resolves for the person", async () => {
    await setWorkspace(true)
    const conversationId = await turn(member.actor, recording([ANSWER]).models)
    const detail = await runAs(database, member.actor)(conversationDetail(conversationId))
    const stored = answerText(detail.messages)
    const [, block] = splitAnswer(stored)
    expect(block?.kind).toBe("block")
    if (block?.kind !== "block") return
    expect(block.program).toContain(`[[Roadmap]]<!--audit:doc:${roadmapId}-->`)
    expect(inspectProgram(block.program)).toEqual([])
  })

  test("read with the switch off, the same answer is its text version; history replays as text", async () => {
    await setWorkspace(true)
    const conversationId = await turn(member.actor, recording([ANSWER]).models)
    await setPersonal(member, false)
    try {
      const detail = await runAs(database, member.actor)(conversationDetail(conversationId))
      const text = answerText(detail.messages)
      expect(text).not.toContain("```")
      expect(text).toContain(`| [[Roadmap]]<!--audit:doc:${roadmapId}--> | 3 |`)
      expect(text).toContain("**Open items**")

      const next = recording(["Fine."])
      await runWith(
        member.actor,
        next.models,
        chatTurn({ conversationId, text: "And now?" }).pipe(Stream.runCollect),
      )
      expect(next.prompts[0]).not.toContain("openui")
      expect(next.prompts[0]).toContain("[[Roadmap]]")

      // A model that writes a block anyway, without instructions, is stored as text.
      const stray = await turn(member.actor, recording([ANSWER]).models)
      const strayDetail = await runAs(database, member.actor)(conversationDetail(stray))
      await setPersonal(member, true)
      const reread = await runAs(database, member.actor)(conversationDetail(stray))
      expect(answerText(reread.messages)).toBe(answerText(strayDetail.messages))
      expect(answerText(reread.messages)).not.toContain("```")
    } finally {
      await setPersonal(member, true)
    }
  })

  test("blocks never reach a tool argument: a task description gets the text version", async () => {
    await setWorkspace(true)
    const description = `Context:\n\n${ANSWER}`
    const chat = recording([
      { tool: "create_task", params: { columnId, title: "From a block", description } },
      "Proposed.",
    ])
    await turn(member.actor, chat.models)
    const rows = await runAs(
      database,
      owner.actor,
    )(
      Effect.gen(function* () {
        const db = yield* Db
        return yield* db.select({ input: aiProposals.input }).from(aiProposals).pipe(Effect.orDie)
      }),
    )
    const stored = JSON.stringify(rows.map((row) => row.input))
    expect(stored).toContain("From a block")
    expect(stored).not.toContain("openui")
    // Stored as rich text: the block arrived as its table and titled chart.
    expect(stored).toContain("Open items")
    expect(stored).toContain(`"type":"table"`)
  })

  test("inserted into a doc, an answer's text version records the reference: the target lists the doc", async () => {
    await setWorkspace(true)
    const conversationId = await turn(member.actor, recording([ANSWER]).models)
    const detail = await runAs(database, member.actor)(conversationDetail(conversationId))
    const markdown = textVersion(answerText(detail.messages))
    const inserted = await runAs(
      database,
      member.actor,
    )(importDoc.execute({ parentId: spaceId, title: "Status notes", markdown }))
    const groups = await runAs(database, member.actor)(backlinks(roadmapId as unknown as EntityId))
    const sources = groups.flatMap((group) => group.items.map((item) => item.sourceId))
    expect(sources).toContain(inserted.id)
  })

  test("the personal export holds the text version", async () => {
    const bundle = await runAs(database, member.actor)(buildPersonalExport(member.userId))
    const exported = JSON.stringify(bundle.aiConversations)
    expect(exported).toContain("**Open items**")
    expect(exported).not.toContain("openui-lang")
  })

  test("the instructions are the same on every request, so a prompt cache keeps them", () => {
    expect(GENERATIVE_UI_INSTRUCTIONS).toContain(MARKER)
    expect(GENERATIVE_UI_INSTRUCTIONS).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})
