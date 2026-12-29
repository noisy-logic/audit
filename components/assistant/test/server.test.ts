/**
 * The assistant on a real server, bundled beside the calendar: a model server on the own network
 * is reached only at the host and port listed for the assistant in `COMPONENT_PRIVATE_HOSTS`; the
 * calendar's tools arrive through `assistant.tools`, and an accepted proposal makes the event as
 * the assistant for the person, through the calendar's own checks; availability and the person's
 * export go through the server.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { deleteDoc, importDoc, setDocRestricted } from "@audit/application/docs/commands"
import { saveDocContent } from "@audit/application/docs/content"
import { postMessage } from "@audit/application/chat/commands"
import { createProject } from "@audit/application/projects/commands"
import { boardFor } from "@audit/application/projects/queries"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { taskDetail } from "@audit/application/tasks/queries"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { BoardId, ChannelId, DocId, EntityId, TaskId } from "@audit/domain/ids"
import { extractLinks } from "@audit/editor/links"
import { markdownToJson } from "@audit/editor/markdown"
import { jsonToState } from "@audit/editor/ydoc"
import { type Person, runAs } from "@audit/testkit/fixtures"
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
    enable: ["assistant", "calendar"],
    privateHosts: [`assistant=127.0.0.1:${listed.port}`],
  })
}, 120_000)

afterAll(async () => {
  await server?.stop()
  listed?.stop(true)
  unlisted?.stop(true)
})

test("a model server on the own network is reached only where the operator listed it", async () => {
  const good = await provider(listed.port!)
  const bad = await provider(unlisted.port!)
  // Saving says it at once, naming the setting and the value to put in it.
  const setting = `assistant=127.0.0.1:${unlisted.port}`
  const views = await json<ReadonlyArray<{ id: string; status: string; lastTestError: string }>>(
    await owner("GET", `${BASE}/admin/providers`),
  )
  expect(views.find((view) => view.id === good.id)?.status).toBe("untested")
  const saved = views.find((view) => view.id === bad.id)
  expect(saved?.status).toBe("failed")
  expect(saved?.lastTestError).toContain("COMPONENT_PRIVATE_HOSTS")
  expect(saved?.lastTestError).toContain(setting)
  const check = async (id: string) =>
    json<{ ok: boolean; message: string }>(
      await owner("POST", `${BASE}/admin/providers/${id}/test`),
    )
  expect(await check(good.id)).toMatchObject({ ok: true, message: "OK" })
  const refused = await check(bad.id)
  expect(refused.ok).toBe(false)
  expect(refused.message).toContain(setting)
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

/** One turn of the owner in a new conversation, the model scripted; the events it streamed. */
const turn = async (cookie: string, ...replies: Parameters<typeof model.script.push>) => {
  model.script.push(...replies)
  const conversation = await json<{ id: string }>(
    await server.fetch("POST", `${BASE}/conversations`, cookie, {}),
  )
  const response = await server.fetch(
    "POST",
    `${BASE}/conversations/${conversation.id}/messages`,
    cookie,
    { text: "Go" },
  )
  expect(response.status).toBe(200)
  return { conversationId: conversation.id, events: await eventsOf(response) }
}

const proposalOf = (events: ReadonlyArray<Readonly<Record<string, unknown>>>) => {
  const found = events.find((event) => event.type === "proposal")
  if (found === undefined) throw new Error(JSON.stringify(events))
  return String(found.proposalId)
}

const resultOf = (events: ReadonlyArray<Readonly<Record<string, unknown>>>) =>
  events.find((event) => event.type === "tool_result")?.output

const detail = (person: Person, taskId: string) =>
  runAs(server.db, person.actor)(taskDetail(taskId as TaskId))

/** Waits until `check` answers something other than `undefined`: the inbox is filled after the request. */
const eventually = async <A>(check: () => Promise<A | undefined>, tries = 100) => {
  for (let tried = 0; tried < tries; tried += 1) {
    const value = await check()
    if (value !== undefined) return value
    await Bun.sleep(100)
  }
  throw new Error("timed out waiting")
}

describe("the task and doc tools, on core", () => {
  let mia: { person: Person; cookie: string }
  let ship: string
  let docs: string
  let notesId: string

  beforeAll(async () => {
    mia = await server.addMember("Mia Lund")
    const project = await runAs(
      server.db,
      server.owner.actor,
    )(createProject.execute({ name: "Ops" }))
    const board = (await runAs(server.db, server.owner.actor)(defaultBoardId(project.id)))!
    const task = (title: string, assignees: ReadonlyArray<string>) =>
      runAs(
        server.db,
        server.owner.actor,
      )(createTask.execute({ boardId: board, title, assignees: assignees as never }))
    ship = (await task("Ship it", [server.owner.userId])).id
    docs = (await task("Write docs", [])).id
    notesId = (
      await runAs(
        server.db,
        server.owner.actor,
      )(
        importDoc.execute({
          parentId: WORKSPACE_SPACE_ID as EntityId,
          title: "Runbook",
          markdown: "Restart the server.",
        }),
      )
    ).id
  })

  test("my_tasks lists the person's open tasks", async () => {
    const { events } = await turn(
      server.ownerCookie,
      { call: { name: "my_tasks", input: {} } },
      { text: "One task." },
    )
    expect(resultOf(events)).toEqual([
      expect.objectContaining({ ref: "ops#1", title: "Ship it", priority: "none" }),
    ])
    const forMia = await turn(mia.cookie, { call: { name: "my_tasks", input: {} } }, { text: "-" })
    expect(resultOf(forMia.events)).toEqual([])
  })

  test("update, move and assign are proposals the assistant makes for the person once accepted", async () => {
    const update = await turn(
      server.ownerCookie,
      { call: { name: "update_task", input: { ref: "ops#2", title: "Write the docs" } } },
      { call: { name: "move_task", input: { ref: "ops#2", column: "done" } } },
      { call: { name: "assign_task", input: { ref: "ops#2", assignees: [mia.person.userId] } } },
      { text: "Three proposals." },
    )
    const ids = update.events.filter((event) => event.type === "proposal")
    expect(ids).toHaveLength(3)
    // Nothing is made before they are accepted.
    expect((await detail(server.owner, docs)).title).toBe("Write docs")
    for (const proposal of ids) {
      expect(
        await json<{ status: string }>(
          await owner("POST", `${BASE}/proposals/${String(proposal.proposalId)}/accept`),
        ),
      ).toMatchObject({ status: "approved" })
    }
    const after = await detail(server.owner, docs)
    expect(after.title).toBe("Write the docs")
    expect(after.columnCategory).toBe("done")
    expect(after.assignees).toEqual([mia.person.userId])
    // An unknown person or column is refused to the model, and nothing is proposed.
    const refused = await turn(
      server.ownerCookie,
      { call: { name: "assign_task", input: { ref: "ops#2", assignees: ["someone"] } } },
      { text: "-" },
    )
    expect(resultOf(refused.events)).toEqual({ error: "Unknown person" })
  })

  test("link_entities asks first, unless the person lets it run, and runs as the assistant", async () => {
    const asked = await turn(
      server.ownerCookie,
      {
        call: {
          name: "link_entities",
          input: { ref: "ops#1", targetRef: "ops#2", kind: "blocks" },
        },
      },
      { text: "-" },
    )
    const pendingId = proposalOf(asked.events)
    expect(resultOf(asked.events)).toMatchObject({ status: "pending" })
    // The person hears of it in their inbox.
    await eventually(async () => {
      const inbox = await json<ReadonlyArray<unknown>>(await owner("GET", "/api/notifications"))
      return JSON.stringify(inbox).includes("Link tasks (blocks)") ? true : undefined
    })
    expect((await detail(server.owner, ship)).relations).toEqual([])
    await json(await owner("PATCH", `${BASE}/preferences`, { autoApproveTools: ["link_entities"] }))
    const auto = await turn(
      server.ownerCookie,
      {
        call: {
          name: "link_entities",
          input: { ref: "ops#1", targetRef: "ops#2", kind: "relates" },
        },
      },
      { text: "-" },
    )
    expect(resultOf(auto.events)).toMatchObject({ status: "approved" })
    expect((await detail(server.owner, ship)).relations).toContainEqual(
      expect.objectContaining({ kind: "relates" }),
    )
    const decided = await json<ReadonlyArray<{ id: string; status: string }>>(
      await owner("GET", `${BASE}/proposals?conversationId=${auto.conversationId}`),
    )
    expect(decided).toEqual([expect.objectContaining({ status: "approved" })])
    expect(decided.map((one) => one.id)).not.toContain(pendingId)
  })

  test("a doc edit is the person's own once accepted, and a doc changed since refuses it", async () => {
    const first = await turn(
      server.ownerCookie,
      {
        call: {
          name: "propose_doc_edit",
          input: { docId: notesId, markdown: "Restart it, then see [[ops#1]]." },
        },
      },
      { text: "-" },
    )
    const proposalId = proposalOf(first.events)
    const [shown] = await json<
      ReadonlyArray<{ preview: { diff: { before: string; after: string } } }>
    >(await owner("GET", `${BASE}/proposals?conversationId=${first.conversationId}`))
    expect(shown?.preview.diff).toEqual({
      before: expect.stringContaining("Restart the server."),
      after: "Restart it, then see [[ops#1]].",
    })
    const second = await turn(
      server.ownerCookie,
      { call: { name: "propose_doc_edit", input: { docId: notesId, markdown: "Other." } } },
      { text: "-" },
    )
    expect(
      await json<{ status: string }>(await owner("POST", `${BASE}/proposals/${proposalId}/accept`)),
    ).toMatchObject({ status: "approved" })
    // The second was made from the text before: refused, and it waits again.
    const stale = await owner("POST", `${BASE}/proposals/${proposalOf(second.events)}/accept`)
    expect(stale.status).toBe(409)
    const [again] = await json<ReadonlyArray<{ status: string }>>(
      await owner("GET", `${BASE}/proposals?conversationId=${second.conversationId}`),
    )
    expect(again?.status).toBe("pending")
  })

  test("previews name their target; what the person cannot see is unknown, never named", async () => {
    const space = WORKSPACE_SPACE_ID as EntityId
    const secret = (
      await runAs(
        server.db,
        server.owner.actor,
      )(importDoc.execute({ parentId: space, title: "Secret memo", markdown: "Owner only." }))
    ).id
    await runAs(
      server.db,
      server.owner.actor,
    )(setDocRestricted.execute({ docId: secret, restricted: true }))
    const gone = (
      await runAs(
        server.db,
        server.owner.actor,
      )(importDoc.execute({ parentId: space, title: "Gone memo", markdown: "Bin." }))
    ).id
    await runAs(server.db, server.owner.actor)(deleteDoc.execute({ docId: gone }))
    const hidden = await runAs(
      server.db,
      server.owner.actor,
    )(createProject.execute({ name: "Hidden", visibility: "restricted" }))
    const hiddenBoard = (await runAs(server.db, server.owner.actor)(defaultBoardId(hidden.id)))!
    await runAs(
      server.db,
      server.owner.actor,
    )(createTask.execute({ boardId: hiddenBoard, title: "Quiet" }))
    const [hiddenChannel] = await server.db.superuser<Array<{ id: string }>>`
      select id from channels where project_id = ${hidden.id} and kind = 'public'`
    const first = await turn(
      mia.cookie,
      { call: { name: "propose_doc_edit", input: { docId: secret, markdown: "x" } } },
      { call: { name: "propose_doc_edit", input: { docId: gone, markdown: "x" } } },
      { call: { name: "create_task", input: { boardId: hiddenBoard, title: "x" } } },
      { text: "-" },
    )
    const second = await turn(
      mia.cookie,
      { call: { name: "move_task", input: { ref: "hidden#1", column: "done" } } },
      { call: { name: "draft_message", input: { channelId: hiddenChannel!.id, markdown: "x" } } },
      {
        call: {
          name: "propose_doc_edit",
          input: { docId: notesId, markdown: "x".repeat(2_000_001) },
        },
      },
      { text: "-" },
    )
    const events = [...first.events, ...second.events]
    const outputs = events
      .filter((event) => event.type === "tool_result")
      .map((event) => event.output)
    expect(outputs.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => ({ error: "Not found" })))
    expect(JSON.stringify(outputs)).not.toContain("Quiet")
    expect(outputs[5]).toMatchObject({ error: expect.stringContaining("2,000,000") })
    expect(events.filter((event) => event.type === "proposal")).toEqual([])

    // What she sees is named in the preview: the task, the column, the people and the channel.
    const [channel] = await server.db.superuser<Array<{ id: string; name: string }>>`
      select c.id, e.title as name from channels c join entities e on e.id = c.id
      where c.project_id = (select project_id from tasks where id = ${docs}) and c.kind = 'public'`
    const named = await turn(
      mia.cookie,
      { call: { name: "move_task", input: { ref: "ops#2", column: "done" } } },
      { call: { name: "assign_task", input: { ref: "ops#2", assignees: [mia.person.userId] } } },
      { call: { name: "draft_message", input: { channelId: channel!.id, markdown: "Hello" } } },
      { text: "-" },
    )
    const previews = await json<ReadonlyArray<{ preview: { summary: string; fields: unknown } }>>(
      await server.fetch(
        "GET",
        `${BASE}/proposals?conversationId=${named.conversationId}`,
        mia.cookie,
      ),
    )
    const text = JSON.stringify(previews)
    expect(text).toContain("ops#2")
    expect(text).toMatch(/"value":"Done"/i)
    expect(text).toContain("Mia Lund")
    expect(text).not.toContain(mia.person.userId)
    expect(text).toContain(`#${channel!.name}`)
  })

  test("a generated block keeps its links live; read with the switch off, in a tool or in the export it is text", async () => {
    const answer = [
      "Here is where the runbook stands.",
      "",
      "```openui-lang",
      "root = Stack([table, chart])",
      'table = Table(["Doc", "Open"], [["[[Runbook]]", 3]])',
      'chart = BarChart("Open items", ["Runbook"], [Series("Open", [3])])',
      "```",
    ].join("\n")
    const answerOf = async (conversationId: string) => {
      const view = await json<{
        messages: ReadonlyArray<{
          role: string
          parts: ReadonlyArray<{ type: string; text?: string }>
        }>
      }>(await owner("GET", `${BASE}/conversations/${conversationId}`))
      return view.messages
        .filter((message) => message.role === "assistant")
        .flatMap((message) =>
          message.parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])),
        )
        .join("\n")
    }
    const { conversationId } = await turn(server.ownerCookie, { text: answer })
    expect(await answerOf(conversationId)).toContain(`[[Runbook]]<!--audit:doc:${notesId}-->`)

    await json(await owner("PATCH", `${BASE}/preferences`, { generativeUi: false }))
    try {
      const text = await answerOf(conversationId)
      expect(text).not.toContain("```")
      expect(text).toContain("**Open items**")
      // The next turn replays it as text, without the instructions.
      const before = model.prompts.length
      model.script.push({ text: "Fine." })
      const next = await owner("POST", `${BASE}/conversations/${conversationId}/messages`, {
        text: "And now?",
      })
      await eventsOf(next)
      expect(model.prompts[before]).not.toContain("openui")
      expect(model.prompts[before]).toContain("[[Runbook]]")
    } finally {
      await json(await owner("PATCH", `${BASE}/preferences`, { generativeUi: true }))
    }

    // A block never reaches a tool's argument: the task's description gets its text version.
    const [task] = await server.db.superuser<Array<{ board_id: string }>>`
      select board_id from tasks where id = ${ship}`
    const boardId = task!.board_id
    const proposed = await turn(
      server.ownerCookie,
      {
        call: {
          name: "create_task",
          input: { boardId, title: "From a block", description: `Context:\n\n${answer}` },
        },
      },
      { text: "Proposed." },
    )
    proposalOf(proposed.events)
    const [stored] = await server.db.superuser<Array<{ input: unknown }>>`
      select input from component_assistant.ai_proposals
      where conversation_id = ${proposed.conversationId}`
    expect(JSON.stringify(stored?.input)).toContain("Open items")
    expect(JSON.stringify(stored?.input)).not.toContain("openui")

    // The person's export holds the text version.
    const exported = JSON.stringify(await json(await owner("GET", "/api/me/export")))
    expect(exported).toContain("**Open items**")
    expect(exported).not.toContain("openui-lang")
  })

  test("a stored answer has its wikilinks resolved for the person it answers", async () => {
    const { conversationId } = await turn(server.ownerCookie, {
      text: "Start with [[ops#1]] and [[Runbook]].",
    })
    const view = await json<{
      messages: ReadonlyArray<{
        role: string
        parts: ReadonlyArray<{ type: string; text?: string }>
      }>
    }>(await owner("GET", `${BASE}/conversations/${conversationId}`))
    const answer = view.messages.find((message) => message.role === "assistant")
    const text = answer?.parts.find((part) => part.type === "text")?.text ?? ""
    const targets = Object.fromEntries(
      extractLinks(markdownToJson(text)).map((link) => [link.title, link.targetId]),
    )
    expect(targets["ops#1"]).toBe(ship)
    expect(targets["Runbook"]).toBe(notesId)
  })

  test("a passage found by search names its heading, and an answer citing it links to the heading", async () => {
    const docId = (
      await runAs(
        server.db,
        server.owner.actor,
      )(
        importDoc.execute({
          parentId: WORKSPACE_SPACE_ID as EntityId,
          title: "Roadmap",
          markdown: "Intro text.\n\n# Goals\n\nPangolin quarterly target.",
        }),
      )
    ).id
    const passage = (anchor?: string) =>
      eventually(async () => {
        const [row] = await server.db.superuser<
          Array<{ anchor: string | null; heading: string | null; text: string }>
        >`select anchor, heading, text from component_assistant.embeddings
          where entity_id = ${docId} and text like '%Pangolin%'`
        return row !== undefined && (anchor === undefined || row.anchor === anchor)
          ? row
          : undefined
      }, 300)
    const before = await passage()
    expect(before.heading).toBe("Goals")
    // An import gives the heading an id at once.
    expect(before.anchor).toMatch(/^[a-z0-9]{6}$/)

    // Only the heading's id changes: the passage's text stays, its anchor follows.
    await runAs(
      server.db,
      server.owner.actor,
    )(
      saveDocContent.execute({
        docId: docId as DocId,
        ydocState: jsonToState(
          markdownToJson("Intro text.\n\n# Goals ^goals1\n\nPangolin quarterly target."),
        ),
      }),
    )
    expect((await passage("goals1")).text).toBe(before.text)

    const search = await turn(
      mia.cookie,
      { call: { name: "search_workspace", input: { query: "Pangolin quarterly" } } },
      { text: "-" },
    )
    const hits = resultOf(search.events) as ReadonlyArray<{ itemId: string; cite: string }>
    const hit = hits.find((found) => found.itemId === docId)
    expect(hit?.cite).toBe("[[Roadmap#Goals]]")

    const { conversationId } = await turn(mia.cookie, {
      text: `The target is set in ${hit?.cite}.`,
    })
    const view = await json<{
      messages: ReadonlyArray<{
        role: string
        parts: ReadonlyArray<{ type: string; text?: string }>
      }>
    }>(await server.fetch("GET", `${BASE}/conversations/${conversationId}`, mia.cookie))
    const answer = view.messages.find((message) => message.role === "assistant")
    const [link] = extractLinks(
      markdownToJson(answer?.parts.find((part) => part.type === "text")?.text ?? ""),
    )
    expect(link).toMatchObject({ targetType: "doc", targetId: docId, anchor: "goals1" })
  })
})

describe("editor, chat and board actions", () => {
  let boardId: string
  let columnIds: ReadonlyArray<string>
  let parent: { id: string; columnId: string }
  let pageId: string
  let channelId: string

  const action = (body: unknown, cookie = server.ownerCookie) =>
    server.fetch("POST", `${BASE}/actions`, cookie, body)

  beforeAll(async () => {
    const project = await runAs(
      server.db,
      server.owner.actor,
    )(createProject.execute({ name: "Board" }))
    boardId = (await runAs(server.db, server.owner.actor)(defaultBoardId(project.id)))!
    columnIds = (
      await runAs(server.db, server.owner.actor)(boardFor(boardId as BoardId))
    ).columns.map((column) => column.id)
    const created = await runAs(
      server.db,
      server.owner.actor,
    )(createTask.execute({ boardId: boardId as BoardId, title: "Release" }))
    parent = { id: created.id, columnId: created.columnId }
    const [channel] = await server.db.superuser<Array<{ id: string }>>`
      select id from channels where project_id = ${project.id} and kind = 'public'`
    channelId = channel!.id
    pageId = (
      await runAs(
        server.db,
        server.owner.actor,
      )(
        importDoc.execute({
          parentId: WORKSPACE_SPACE_ID as EntityId,
          title: "Page",
          markdown: "Draft text.",
        }),
      )
    ).id
  })

  test("an editor action answers the model's text, and refuses without a selection", async () => {
    model.script.push({ text: "Clearer text." })
    const sent = model.prompts.length
    expect(
      await json(
        await action({ surface: "editor", action: "rewrite", docId: pageId, selection: "Draft." }),
      ),
    ).toEqual({ text: "Clearer text.", proposals: [] })
    expect(model.prompts.slice(sent).join()).toContain("Draft.")
    expect(
      (await action({ surface: "editor", action: "summarize", docId: pageId, selection: " " }))
        .status,
    ).toBe(400)
    expect(model.prompts.length).toBe(sent + 1)
  })

  test("a chat action reads the channel as the person sees it", async () => {
    const sent = model.prompts.length
    // Nothing said yet: no model call.
    expect(
      await json(await action({ surface: "chat", action: "summarize_channel", channelId })),
    ).toEqual({ text: null, proposals: [] })
    expect(model.prompts.length).toBe(sent)
    await runAs(
      server.db,
      server.owner.actor,
    )(
      postMessage.execute({
        channelId: channelId as ChannelId,
        body: markdownToJson("We ship on Friday.") as never,
      }),
    )
    model.script.push({ text: "You could say: sounds good." })
    expect(await json(await action({ surface: "chat", action: "draft_reply", channelId }))).toEqual(
      { text: "You could say: sounds good.", proposals: [] },
    )
    expect(model.prompts.slice(sent).join()).toContain("We ship on Friday.")
  })

  test("triage proposes only moves that match the board, as pending proposals", async () => {
    const target = columnIds.find((id) => id !== parent.columnId)!
    model.script.push({
      text: JSON.stringify({
        summary: "Board is busy.",
        suggestions: [
          { type: "move", taskId: parent.id, columnId: target },
          { type: "move", taskId: "not-a-task", columnId: target },
          { type: "move", taskId: parent.id, columnId: "not-a-column" },
        ],
      }),
    })
    const result = await json<{ text: string; proposals: ReadonlyArray<string> }>(
      await action({ surface: "board", action: "triage", boardId }),
    )
    expect(result.text).toBe("Board is busy.")
    expect(result.proposals).toHaveLength(1)
    const pending = await json<ReadonlyArray<{ id: string }>>(
      await owner("GET", `${BASE}/proposals?status=pending`),
    )
    expect(pending.map((one) => one.id)).toContain(String(result.proposals[0]))
    expect(String((await detail(server.owner, parent.id)).columnId)).toBe(parent.columnId)
  })

  test("break down proposes tasks in the parent's column; accepting makes one there", async () => {
    model.script.push({
      text: `\`\`\`json\n${JSON.stringify({
        summary: "Two steps.",
        suggestions: [
          { type: "subtask", title: "Draft notes", description: "Outline the changes" },
          { type: "subtask", title: "   " },
          { type: "move", taskId: parent.id, columnId: columnIds[0] },
        ],
      })}\n\`\`\``,
    })
    const result = await json<{ text: string; proposals: ReadonlyArray<string> }>(
      await action({ surface: "board", action: "break_down", boardId, taskId: parent.id }),
    )
    expect(result).toMatchObject({ text: "Two steps." })
    expect(result.proposals).toHaveLength(1)
    const accepted = await json<{ result: { output: { taskId: string } } }>(
      await owner("POST", `${BASE}/proposals/${result.proposals[0]}/accept`),
    )
    const made = await detail(server.owner, accepted.result.output.taskId)
    expect(made).toMatchObject({ title: "Draft notes", columnId: parent.columnId })
  })

  test("a column's summary reads that column alone; a column not on the board is refused", async () => {
    const other = columnIds.find((id) => id !== parent.columnId)!
    model.script.push({ text: "One task waits." })
    const sent = model.prompts.length
    expect(
      await json(
        await action({
          surface: "board",
          action: "summarize_column",
          boardId,
          columnId: parent.columnId,
        }),
      ),
    ).toEqual({ text: "One task waits.", proposals: [] })
    const read = model.prompts.slice(sent).join()
    expect(read).toContain(`[column id ${parent.columnId}]`)
    expect(read).not.toContain(`[column id ${other}]`)
    expect(
      (
        await action({
          surface: "board",
          action: "summarize_column",
          boardId,
          columnId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(404)
    expect(model.prompts.length).toBe(sent + 1)
  })

  test("unparseable output keeps its text; a task not on the board is refused", async () => {
    model.script.push({ text: "Sorry, no JSON here." })
    expect(await json(await action({ surface: "board", action: "triage", boardId }))).toEqual({
      text: "Sorry, no JSON here.",
      proposals: [],
    })
    const sent = model.prompts.length
    expect(
      (
        await action({
          surface: "board",
          action: "break_down",
          boardId,
          taskId: crypto.randomUUID(),
        })
      ).status,
    ).toBe(404)
    expect(model.prompts.length).toBe(sent)
  })

  test("a board action needs only the board feature, and none runs with it off", async () => {
    const settings = await json<Record<string, unknown>>(
      await owner("GET", `${BASE}/admin/settings`),
    )
    const features = settings.features as Record<string, boolean>
    const save = (changed: Record<string, boolean>) =>
      owner("PUT", `${BASE}/admin/settings`, { ...settings, features: { ...features, ...changed } })
    await json(await save({ assistant: false }))
    model.script.push({ text: JSON.stringify({ summary: "Fine.", suggestions: [] }) })
    expect(await json(await action({ surface: "board", action: "triage", boardId }))).toMatchObject(
      { text: "Fine." },
    )
    await json(await save({ assistant: true, board: false }))
    const sent = model.prompts.length
    expect((await action({ surface: "board", action: "triage", boardId })).status).toBe(409)
    expect(model.prompts.length).toBe(sent)
    await json(await save({}))
  })
})

test("the person's export holds their conversations", async () => {
  await json(await owner("POST", `${BASE}/conversations`, { title: "Kept for the export" }))
  const exported = await json<Record<string, unknown>>(await owner("GET", "/api/me/export"))
  expect(JSON.stringify(exported)).toContain("Kept for the export")
})
