/**
 * The assistant on a real server, bundled beside the calendar: a model server on the own network
 * is reached only at the host and port listed for the assistant in `COMPONENT_PRIVATE_HOSTS`; the
 * calendar's tools arrive through `assistant.tools`, and an accepted proposal makes the event as
 * the assistant for the person, through the calendar's own checks; availability and the person's
 * export go through the server.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { importDoc } from "@audit/application/docs/commands"
import { createProject } from "@audit/application/projects/commands"
import { defaultBoardId } from "@audit/application/projects/read"
import { createTask } from "@audit/application/tasks/commands"
import { taskDetail } from "@audit/application/tasks/queries"
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId, TaskId } from "@audit/domain/ids"
import { extractLinks } from "@audit/editor/links"
import { markdownToJson } from "@audit/editor/markdown"
import { type Person, runAs } from "@audit/testkit/fixtures"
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
const eventually = async <A>(check: () => Promise<A | undefined>) => {
  for (let tries = 0; tries < 100; tries += 1) {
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
    )(createProject.execute({ key: "OPS", name: "Ops" }))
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
      expect.objectContaining({ key: "OPS-1", title: "Ship it", priority: "none" }),
    ])
    const forMia = await turn(mia.cookie, { call: { name: "my_tasks", input: {} } }, { text: "-" })
    expect(resultOf(forMia.events)).toEqual([])
  })

  test("update, move and assign are proposals the assistant makes for the person once accepted", async () => {
    const update = await turn(
      server.ownerCookie,
      { call: { name: "update_task", input: { key: "OPS-2", title: "Write the docs" } } },
      { call: { name: "move_task", input: { key: "OPS-2", column: "done" } } },
      { call: { name: "assign_task", input: { key: "OPS-2", assignees: [mia.person.userId] } } },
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
      { call: { name: "assign_task", input: { key: "OPS-2", assignees: ["someone"] } } },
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
          input: { key: "OPS-1", targetKey: "OPS-2", kind: "blocks" },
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
          input: { key: "OPS-1", targetKey: "OPS-2", kind: "relates" },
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
          input: { docId: notesId, markdown: "Restart it, then see [[OPS-1]]." },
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
      after: "Restart it, then see [[OPS-1]].",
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

  test("a stored answer has its wikilinks resolved for the person it answers", async () => {
    const { conversationId } = await turn(server.ownerCookie, {
      text: "Start with [[OPS-1]] and [[Runbook]].",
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
    expect(targets["Ship it"]).toBe(ship)
    expect(targets["Runbook"]).toBe(notesId)
  })
})

test("the person's export holds their conversations", async () => {
  await json(await owner("POST", `${BASE}/conversations`, { title: "Kept for the export" }))
  const exported = await json<Record<string, unknown>>(await owner("GET", "/api/me/export"))
  expect(JSON.stringify(exported)).toContain("Kept for the export")
})
