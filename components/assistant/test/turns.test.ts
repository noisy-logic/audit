/**
 * A turn's limits and a proposal's decisions, on the test host: the budget stops a turn before its
 * next model call, also for turns running at once; a person who stops a turn stops its model
 * calls and still pays for what was used; a tool call is stored only with its result; nobody
 * talks in someone else's conversation or about a page they may not read; a proposal is decided
 * once, whatever races it, and only a low-risk tool may run without asking.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { extensionRef } from "@audit/component-sdk/server"
import type { AssistantToolProvider } from "../src/tools.ts"
import { call, configure, coreItem, member, makeWorld, type World } from "./support/host.ts"
import { eventsOf } from "./support/model.ts"

const tools = extensionRef<AssistantToolProvider>("assistant.tools")

let world: World
const ana = member("Ana")
const ben = member("Ben")

/** Released by a test to let a waiting `slow` tool answer; `started` tells it one waits. */
const open = () => {
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  return { promise: gate.promise, release: gate.resolve, started }
}
let gate = open()
let applied = 0

beforeAll(async () => {
  world = await makeWorld()
  world.host.people.add(ana)
  world.host.people.add(ben)
  await configure(world)
  world.host.provideImplementation(tools, "slow", {
    tools: async () => [
      {
        name: "wait",
        description: "Waits",
        input: { type: "object", properties: {} },
        mode: "read",
      },
      {
        name: "change",
        description: "Proposes a change",
        input: { type: "object", properties: {} },
        mode: "propose",
      },
    ],
    run: async (name) => {
      if (name === "wait") {
        await gate.promise
        return { kind: "result", output: { waited: true }, itemIds: [] }
      }
      return { kind: "proposal", summary: "Change it", fields: [], input: {}, itemIds: [] }
    },
    apply: async () => {
      gate.started.resolve()
      await gate.promise
      applied += 1
      return { output: { changed: true }, itemIds: [] }
    },
  })
})

afterAll(async () => {
  await world.stop()
  await world.host.close()
})

const conversation = async (user = ana) =>
  ((await call(world, user, "POST", "/conversations", {})).body as { id: string }).id

const send = (user: typeof ana, conversationId: string, text = "Go") =>
  world.host.call(user, "POST", `/conversations/${conversationId}/messages`, { body: { text } })

const setBudget = async (monthlyTokenBudget: number | null) => {
  const settings = (await call(world, world.owner, "GET", "/admin/settings")).body as object
  await call(world, world.owner, "PUT", "/admin/settings", { ...settings, monthlyTokenBudget })
}

const stored = async (user: typeof ana, conversationId: string) =>
  (
    (await call(world, user, "GET", `/conversations/${conversationId}`)).body as {
      messages: ReadonlyArray<{
        id: string
        role: string
        parts: ReadonlyArray<{ type: string; callId?: string; text?: string }>
      }>
    }
  ).messages

const usedTokens = async (user: typeof ana) =>
  ((await call(world, user, "GET", "/availability")).body as { usedTokens: number }).usedTokens

/** A proposal of the `slow` component's `change`, pending for `user`. */
const proposal = async (user: typeof ana) => {
  world.model.script.push({ call: { name: "slow__change", input: {} } }, { text: "Proposed." })
  const events = await eventsOf(await send(user, await conversation(user)))
  return String(events.find((event) => event.type === "proposal")?.proposalId)
}

describe("budget and interruption", () => {
  test("the budget stops the turn with a clear error and no further model call", async () => {
    const cy = member("Cy")
    world.host.people.add(cy)
    // One step uses 20 tokens: past this budget, the next step is refused.
    await setBudget(15)
    try {
      world.model.script.push({ call: { name: "whoami", input: {} } }, { text: "Never asked." })
      const before = world.model.prompts.length
      const events = await eventsOf(await send(cy, await conversation(cy)))
      expect(world.model.prompts.length).toBe(before + 1)
      expect(events.at(-1)).toMatchObject({
        type: "error",
        message: expect.stringContaining("budget"),
      })
    } finally {
      world.model.script.length = 0
      await setBudget(null)
    }
  })

  test("concurrent turns cannot together start past the budget", async () => {
    const dee = member("Dee")
    world.host.people.add(dee)
    await setBudget(1)
    try {
      world.model.script.push({ text: "One." }, { text: "Two." })
      const before = world.model.prompts.length
      const [first, second] = [await conversation(dee), await conversation(dee)]
      const turns = await Promise.all(
        [send(dee, first!), send(dee, second!)].map(async (sent) => eventsOf(await sent)),
      )
      expect(world.model.prompts.length).toBe(before + 1)
      expect(turns.filter((events) => events.some((event) => event.type === "error"))).toHaveLength(
        1,
      )
    } finally {
      world.model.script.length = 0
      await setBudget(null)
    }
  })

  test("stopping a turn stops its model calls, still counts what it used, and keeps each call with its result", async () => {
    gate = open()
    world.model.script.push({ call: { name: "slow__wait", input: {} } }, { text: "Never asked." })
    const usedBefore = await usedTokens(ana)
    const before = world.model.prompts.length
    const conversationId = await conversation()
    const response = await send(ana, conversationId)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let seen = ""
    while (!seen.includes('"type":"tool_call"')) {
      const chunk = await reader.read()
      if (chunk.done) throw new Error(`The turn ended first: ${seen}`)
      seen += decoder.decode(chunk.value)
    }
    await reader.cancel()
    gate.release()
    // The tool's answer is stored with its call; nothing more is asked of the model.
    let messages = await stored(ana, conversationId)
    for (let tries = 0; tries < 100 && messages.length < 3; tries += 1) {
      // Waits for the server to store what the stopped turn did; nothing else tells the test.
      await Bun.sleep(20)
      messages = await stored(ana, conversationId)
    }
    expect(world.model.prompts.length).toBe(before + 1)
    world.model.script.length = 0
    const calls = messages.flatMap((message) =>
      message.parts.filter((part) => part.type === "tool-call"),
    )
    const results = messages.flatMap((message) =>
      message.parts.filter((part) => part.type === "tool-result"),
    )
    expect(calls.map((part) => part.callId)).toEqual(results.map((part) => part.callId))
    expect(calls).toHaveLength(1)
    expect(await usedTokens(ana)).toBe(usedBefore + 20)
  })
})

describe("conversations are their person's", () => {
  test("a turn in someone else's conversation is refused before anything is stored", async () => {
    const anas = await conversation(ana)
    const before = world.model.prompts.length
    expect((await send(ben, anas, "Hi")).status).toBe(404)
    expect(await stored(ana, anas)).toEqual([])
    expect(world.model.prompts.length).toBe(before)
  })

  test("asking again answers the last question in place of its failed answer, stored once", async () => {
    const conversationId = await conversation()
    world.model.script.push({ text: "First answer." }, { refuse: { status: 500, body: "down" } })
    await eventsOf(await send(ana, conversationId, "First"))
    const failed = await eventsOf(await send(ana, conversationId, "Second"))
    expect(failed.at(-1)).toMatchObject({ type: "error" })
    const asked = String(failed.find((event) => event.type === "question")?.id)
    const retry = (messageId: string) =>
      world.host.call(ana, "POST", `/conversations/${conversationId}/messages/${messageId}/retry`, {
        body: {},
      })

    // Only the last question can be asked again.
    const first = String(
      (await stored(ana, conversationId)).find((message) => message.role === "user")?.id,
    )
    expect((await retry(first)).status).toBe(400)

    world.model.script.push({ text: "Second answer." })
    const events = await eventsOf(await retry(asked))
    expect(events[0]).toEqual({ type: "question", id: asked })
    expect(events.at(-1)).toEqual({ type: "done" })
    const messages = await stored(ana, conversationId)
    expect(messages.map((message) => [message.role, message.parts])).toEqual([
      ["user", [{ type: "text", text: "First" }]],
      ["assistant", [{ type: "text", text: "First answer." }]],
      ["user", [{ type: "text", text: "Second" }]],
      ["assistant", [{ type: "text", text: "Second answer." }]],
    ])
    // The model saw the question once.
    expect(world.model.prompts.at(-1)?.match(/Second/g)).toHaveLength(1)
  })

  test("deleting a conversation deletes its proposals and what they hold", async () => {
    world.model.script.push({ call: { name: "slow__change", input: {} } }, { text: "Proposed." })
    const conversationId = await conversation()
    await eventsOf(await send(ana, conversationId))
    const listed = async () =>
      (
        (await call(world, ana, "GET", `/proposals?conversationId=${conversationId}`))
          .body as ReadonlyArray<unknown>
      ).length
    expect(await listed()).toBe(1)
    expect((await call(world, ana, "DELETE", `/conversations/${conversationId}`)).status).toBe(204)
    expect(await listed()).toBe(0)
    expect(
      await world.host.sql`select id from ai_proposals where conversation_id = ${conversationId}`,
    ).toHaveLength(0)
  })

  test("a page the person cannot see is refused as context exactly like a missing one", async () => {
    const secret = await coreItem(world, {
      type: "doc",
      title: "Secret",
      text: "Hidden.",
      createdBy: ana.id,
      restricted: true,
    })
    const hidden = await call(world, ben, "POST", "/conversations", { contextEntityId: secret })
    const missing = await call(world, ben, "POST", "/conversations", {
      contextEntityId: crypto.randomUUID(),
    })
    expect(hidden).toEqual(missing)
    expect(hidden.status).toBe(404)
    expect(
      (await call(world, ana, "POST", "/conversations", { contextEntityId: secret })).status,
    ).toBe(201)
  })
})

describe("deciding a proposal", () => {
  test("two approvals at once make the change once; the other is a conflict", async () => {
    gate = open()
    gate.release()
    const proposalId = await proposal(ana)
    const count = applied
    const statuses = await Promise.all(
      [0, 1].map(
        async () => (await call(world, ana, "POST", `/proposals/${proposalId}/accept`)).status,
      ),
    )
    expect(statuses.toSorted()).toEqual([200, 409])
    expect(applied).toBe(count + 1)
  })

  test("a rejection racing an approval waits for it and is a conflict", async () => {
    gate = open()
    const proposalId = await proposal(ana)
    const accepting = call(world, ana, "POST", `/proposals/${proposalId}/accept`)
    await gate.started.promise
    expect((await call(world, ana, "POST", `/proposals/${proposalId}/reject`)).status).toBe(409)
    gate.release()
    expect((await accepting).status).toBe(200)
  })

  test("a rejection leaves nothing behind, and it cannot be accepted after", async () => {
    gate = open()
    gate.release()
    const proposalId = await proposal(ana)
    const count = applied
    expect((await call(world, ana, "POST", `/proposals/${proposalId}/reject`)).body).toMatchObject({
      status: "rejected",
    })
    expect((await call(world, ana, "POST", `/proposals/${proposalId}/accept`)).status).toBe(409)
    expect(applied).toBe(count)
  })

  test("only a low-risk tool may run without asking; posting a message always asks", async () => {
    const refused = await call(world, ana, "PATCH", "/preferences", {
      autoApproveTools: ["draft_message"],
    })
    expect(refused.status).toBe(400)
    expect(
      (await call(world, ana, "PATCH", "/preferences", { autoApproveTools: ["link_entities"] }))
        .status,
    ).toBe(200)
    await call(world, ana, "PATCH", "/preferences", { autoApproveTools: [] })
  })
})
