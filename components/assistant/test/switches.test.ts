/**
 * The switches for generated interfaces and the call rate limit, on the test host: answers carry
 * the generated-block instructions only while the workspace and the person both have them on,
 * nobody turns their own on while the workspace has them off, and a person calling far too fast is
 * stopped even with no budget.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { call, configure, member, makeWorld, type World } from "./support/host.ts"
import { eventsOf } from "./support/model.ts"

/** The heading the generated-block instructions start with. */
const MARKER = "# Generated blocks"

let world: World
let providerId: string
const ana = member("Ana")

beforeAll(async () => {
  world = await makeWorld()
  world.host.people.add(ana)
  providerId = await configure(world)
})

afterAll(async () => {
  await world.stop()
  await world.host.close()
})

/** The workspace's switch, as an owner sets it. */
const setWorkspace = async (generativeUi: boolean) => {
  const { body: settings } = await call(world, world.owner, "GET", "/admin/settings")
  const saved = await call(world, world.owner, "PUT", "/admin/settings", {
    ...(settings as object),
    generativeUi,
  })
  expect(saved.status).toBe(200)
}

/** The system prompt of one turn of Ana's. */
const turnPrompt = async () => {
  const conversation = (await call(world, ana, "POST", "/conversations", {})).body as { id: string }
  world.model.script.push({ text: "Plain answer." })
  const before = world.model.prompts.length
  const response = await world.host.call(
    ana,
    "POST",
    `/conversations/${conversation.id}/messages`,
    {
      body: { text: "Hello" },
    },
  )
  await eventsOf(response)
  expect(world.model.prompts.length).toBe(before + 1)
  return world.model.prompts.at(-1)!
}

describe("generated interfaces", () => {
  test("on by default, for the workspace and for each person", async () => {
    expect((await call(world, ana, "GET", "/availability")).body).toMatchObject({
      generativeUi: true,
      generativeUiWorkspace: true,
    })
    expect((await call(world, ana, "GET", "/preferences")).body).toEqual({
      enabled: true,
      autoApproveTools: [],
      generativeUi: true,
    })
  })

  for (const workspace of [true, false]) {
    for (const personal of [true, false]) {
      test(`workspace ${workspace ? "on" : "off"}, person ${personal ? "on" : "off"}: instructions ${workspace && personal ? "sent" : "absent"}`, async () => {
        await setWorkspace(true)
        expect(
          (await call(world, ana, "PATCH", "/preferences", { generativeUi: personal })).status,
        ).toBe(200)
        await setWorkspace(workspace)
        const effective = workspace && personal
        expect((await call(world, ana, "GET", "/availability")).body).toMatchObject({
          generativeUi: effective,
          generativeUiWorkspace: workspace,
        })
        expect((await turnPrompt()).includes(MARKER)).toBe(effective)
      })
    }
  }

  test("with the workspace off, nobody can turn their own on; turning it off still works", async () => {
    await setWorkspace(true)
    await call(world, ana, "PATCH", "/preferences", { generativeUi: false })
    await setWorkspace(false)
    expect((await call(world, ana, "PATCH", "/preferences", { generativeUi: true })).status).toBe(
      403,
    )
    expect((await call(world, ana, "GET", "/preferences")).body).toMatchObject({
      generativeUi: false,
    })
    // Other preferences still save, and an explicit off is accepted.
    expect(
      (
        await call(world, world.owner, "PATCH", "/preferences", {
          generativeUi: false,
          autoApproveTools: [],
        })
      ).status,
    ).toBe(200)
    await setWorkspace(true)
  })
})

describe("every entry point", () => {
  const entryPoints = async () => [
    (await call(world, ana, "POST", "/conversations", {})).body,
    (
      await call(world, ana, "POST", "/actions", {
        surface: "editor",
        action: "rewrite",
        docId: crypto.randomUUID(),
        selection: "Text.",
      })
    ).body,
    (await call(world, ana, "PUT", "/upkeep", { enabled: true })).body,
    (await call(world, ana, "PUT", `/projects/${crypto.randomUUID()}/digest`, { enabled: true }))
      .body,
  ]

  test("refuses with AI off or over the budget, and no model is called", async () => {
    const { body: settings } = await call(world, world.owner, "GET", "/admin/settings")
    const before = world.model.prompts.length
    try {
      for (const changed of [{ enabled: false }, { monthlyTokenBudget: 0 }]) {
        await call(world, world.owner, "PUT", "/admin/settings", {
          ...(settings as object),
          ...changed,
        })
        expect(await entryPoints()).toEqual(
          Array.from({ length: 4 }, () => ({
            error: expect.objectContaining({ code: "unavailable" }),
          })),
        )
      }
    } finally {
      await call(world, world.owner, "PUT", "/admin/settings", settings)
    }
    expect(world.model.prompts.length).toBe(before)
  })
})

describe("the call rate limit", () => {
  test("a person calling far too fast is stopped even with no budget set", async () => {
    const statuses: Array<number> = []
    for (let attempt = 0; attempt < 61; attempt++) {
      statuses.push(
        (await call(world, world.owner, "POST", `/admin/providers/${providerId}/test`)).status,
      )
    }
    // What connecting the provider asked counts too.
    expect(statuses.slice(0, 50).every((status) => status === 200)).toBe(true)
    const refused = await call(world, world.owner, "POST", `/admin/providers/${providerId}/test`)
    expect(refused.status).toBe(429)
    expect(refused.body).toMatchObject({ error: { code: "rate_limited" } })
  })
})
