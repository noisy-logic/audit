/**
 * Connecting a provider with its key alone: its models are read, one is chosen and tried as a
 * conversation calls it, and the first that works answers everyone; what each provider is asked,
 * and which of its models are offered.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { ServerHost } from "@audit/component-sdk/server"
import type { ProviderConfig, ProviderKind, ProviderView } from "../src/config.ts"
import { suggestedModels } from "../src/connect.ts"
import { createModels } from "../src/models.ts"
import { API_KEY, call, makeWorld, MODELS, type World } from "./support/host.ts"
import { eventsOf } from "./support/model.ts"

describe("connecting", () => {
  let world: World
  beforeEach(async () => {
    world = await makeWorld()
  })
  afterEach(async () => {
    await world.stop()
    await world.host.close()
  })

  const add = (input: object = {}) =>
    call(world, world.owner, "POST", "/admin/providers", {
      kind: "openai_compatible",
      baseUrl: `${MODELS}/v1`,
      apiKey: API_KEY,
      ...input,
    })
  const providers = async () =>
    (await call(world, world.owner, "GET", "/admin/providers")).body as Array<ProviderView>
  const settings = async () =>
    (await call(world, world.owner, "GET", "/admin/settings")).body as {
      enabled: boolean
      defaultProviderId: string | null
    }

  test("a key is enough: a model is chosen, AI is on, and chatting works", async () => {
    world.model.models = ["test-embed", "whisper-1", "test-large", "test-small"]
    const added = await add()
    expect(added.status).toBe(201)
    const provider = added.body as ProviderView
    expect(provider).toMatchObject({ status: "ok", chatModel: "test-large" })
    expect(provider.models.map(({ id, use }) => [id, use])).toEqual([
      ["test-embed", "embedding"],
      ["test-large", "chat"],
      ["test-small", "chat"],
    ])
    expect(await settings()).toMatchObject({ enabled: true, defaultProviderId: provider.id })
    const { id } = (await call(world, world.owner, "POST", "/conversations", {})).body as {
      id: string
    }
    world.model.script.push({ text: "Hello." })
    const answer = await world.host.call(world.owner, "POST", `/conversations/${id}/messages`, {
      body: { text: "Hi" },
    })
    expect(await eventsOf(answer)).toContainEqual({ type: "delta", text: "Hello." })
  })

  test("the test offers the model the tools a conversation does", async () => {
    await add()
    const sent = JSON.parse(world.model.prompts.at(-1) ?? "{}") as {
      stream: boolean
      tools: Array<{ function: { name: string } }>
    }
    expect(sent.stream).toBe(true)
    expect(sent.tools.map((tool) => tool.function.name)).toContain("search_workspace")
  })

  test("a model that refuses leads to the next one", async () => {
    world.model.models = ["test-old", "test-new"]
    world.model.script.push({ refuse: { status: 400, body: "retired" } })
    expect((await add()).body).toMatchObject({ status: "ok", chatModel: "test-new" })
  })

  test("a key the provider refuses is said and nothing is kept", async () => {
    world.model.key = "sk-another"
    const refused = await add()
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({ error: { code: "key_refused" } })
    expect(await providers()).toEqual([])
    expect([...world.host.secretValues.values()]).not.toContain(API_KEY)
    expect(await settings()).toMatchObject({ enabled: false, defaultProviderId: null })
  })

  test("a refused key never takes the place of one that works", async () => {
    world.model.key = API_KEY
    const { id } = (await add()).body as ProviderView
    const changed = await call(world, world.owner, "PATCH", `/admin/providers/${id}`, {
      apiKey: "sk-mistyped",
    })
    expect(changed.body).toMatchObject({ error: { code: "key_refused" } })
    expect(
      (await call(world, world.owner, "POST", `/admin/providers/${id}/test`)).body,
    ).toMatchObject({ ok: true })
  })

  test("without a list the model is asked for, and one that is named works", async () => {
    world.model.models = null
    const refused = await add()
    expect(refused.body).toMatchObject({ error: { code: "model_needed" } })
    expect(await providers()).toEqual([])
    expect((await add({ chatModel: "local" })).body).toMatchObject({
      status: "ok",
      chatModel: "local",
      models: [],
    })
  })

  test("one that cannot be reached is not kept, and two of a kind have names of their own", async () => {
    const lost = await add({ baseUrl: "https://nowhere.test/v1" })
    expect(lost.body).toMatchObject({ error: { code: "not_connected" } })
    expect(await providers()).toEqual([])
    await add()
    await add()
    expect((await providers()).map((provider) => provider.name)).toEqual([
      "OpenAI-compatible",
      "OpenAI-compatible 2",
    ])
  })

  test("another provider does not take over from the one that answers", async () => {
    const first = (await add()).body as ProviderView
    const second = (await add()).body as ProviderView
    expect(second.id).not.toBe(first.id)
    expect((await settings()).defaultProviderId).toBe(first.id)
  })

  test("an admin whose budget is used up can still connect and test", async () => {
    const first = (await add()).body as ProviderView
    await call(world, world.owner, "PUT", "/admin/settings", {
      ...(await settings()),
      monthlyTokenBudget: 0,
    })
    expect((await add()).status).toBe(201)
    expect(
      (await call(world, world.owner, "POST", `/admin/providers/${first.id}/test`)).body,
    ).toMatchObject({ ok: true })
  })

  test("picking a model tries it; one the provider lacks is named", async () => {
    const { id } = (await add()).body as ProviderView
    world.model.script.push({ refuse: { status: 404, body: "" } })
    const picked = await call(world, world.owner, "PATCH", `/admin/providers/${id}`, {
      chatModel: "test-gone",
    })
    expect(picked.body).toMatchObject({
      status: "failed",
      lastTestError: "The provider has no model called test-gone",
    })
  })

  test("an embedding model's size is asked of the model, so search by meaning can use it", async () => {
    const { id } = (await add()).body as ProviderView
    const changed = await call(world, world.owner, "PATCH", `/admin/providers/${id}`, {
      embeddingModel: "test-embed",
    })
    expect(changed.body).toMatchObject({ embeddingModel: "test-embed", embeddingDimensions: 8 })
    const off = await call(world, world.owner, "PATCH", `/admin/providers/${id}`, {
      embeddingModel: "",
    })
    expect(off.body).toMatchObject({ embeddingModel: "", embeddingDimensions: 0 })
  })
})

describe("what each provider is asked", () => {
  const provider = (kind: ProviderKind): ProviderConfig => ({
    id: "p",
    kind,
    apiKey: "sk-key",
    baseUrl:
      kind === "google"
        ? "https://generativelanguage.googleapis.com/v1beta/openai/"
        : kind === "openai_compatible"
          ? "https://models.test/v1"
          : null,
    chatModel: "a-model",
    embeddingModel: null,
    embeddingDimensions: null,
  })
  const answering = (answer: () => Response) => {
    const asked: Array<{ url: string; headers: Headers; body: string }> = []
    const host = {
      net: {
        fetch: async (url: string, init?: RequestInit) => {
          asked.push({
            url,
            headers: new Headers(init?.headers),
            body: await new Response(init?.body ?? null).text(),
          })
          return answer()
        },
      },
    } as unknown as ServerHost
    return { asked, models: createModels(host) }
  }

  test.each(["openai", "anthropic", "google", "openrouter", "openai_compatible"] as const)(
    "%s never gets a strict tool: a component's schema need not be a strict one",
    async (kind) => {
      const { asked, models } = answering(() => new Response("{}", { status: 400 }))
      const turn = async () => {
        for await (const _ of models.stream(provider(kind), {
          messages: [{ role: "user", content: "Hi" }],
          tools: [
            {
              name: "find",
              description: "Finds",
              input: { type: "object", properties: { q: { type: "string" } }, required: [] },
            },
          ],
          signal: new AbortController().signal,
        })) {
          // Refused before anything streams.
        }
      }
      expect(turn()).rejects.toThrow("HTTP 400")
      await Bun.sleep(50)
      expect(asked[0]?.body).toContain('"find"')
      expect(asked[0]?.body).not.toContain('"strict":true')
    },
  )

  test.each([
    ["openai", "https://api.openai.com/v1/models", "authorization"],
    ["anthropic", "https://api.anthropic.com/v1/models?limit=1000", "x-api-key"],
    ["google", "https://generativelanguage.googleapis.com/v1beta/openai/models", "authorization"],
    [
      "openrouter",
      "https://openrouter.ai/api/v1/models?supported_parameters=tools&sort=most-popular",
      "authorization",
    ],
    ["openai_compatible", "https://models.test/v1/models", "authorization"],
  ] as const)("%s lists its models at %s", async (kind, url, header) => {
    const { asked, models } = answering(() => Response.json({ data: [] }))
    expect(await models.list(provider(kind))).toEqual([])
    expect(asked[0]?.url).toBe(url)
    expect(asked[0]?.headers.get(header)).toContain("sk-key")
  })

  test("only models that chat or embed are offered, OpenAI's newest first", async () => {
    const { models } = answering(() =>
      Response.json({
        data: [
          { id: "gpt-4", created: 1 },
          { id: "gpt-6", created: 9 },
          { id: "gpt-6-mini", created: 8 },
          { id: "gpt-realtime", created: 10 },
          { id: "gpt-image-2", created: 10 },
          { id: "gpt-4o-search-preview", created: 7 },
          { id: "whisper-1", created: 2 },
          { id: "babbage-002", created: 2 },
          { id: "text-embedding-3-large", created: 3 },
        ],
      }),
    )
    const listed = (await models.list(provider("openai"))) ?? []
    expect(listed.map((model) => model.id)).toEqual([
      "gpt-6",
      "gpt-6-mini",
      "text-embedding-3-large",
      "gpt-4",
    ])
    expect(suggestedModels("openai", listed)).toEqual(["gpt-6", "gpt-4", "gpt-6-mini"])
  })

  test("Anthropic's current middle model is suggested, by the name it shows", async () => {
    const { models } = answering(() =>
      Response.json({
        data: [
          { id: "claude-opus-5-6", display_name: "Claude Opus 5.6" },
          { id: "claude-sonnet-5-6", display_name: "Claude Sonnet 5.6" },
          { id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" },
        ],
      }),
    )
    const listed = (await models.list(provider("anthropic"))) ?? []
    expect(listed[1]).toEqual({
      id: "claude-sonnet-5-6",
      name: "Claude Sonnet 5.6",
      use: "chat",
    })
    expect(suggestedModels("anthropic", listed)[0]).toBe("claude-sonnet-5-6")
  })

  test("Google's names lose their prefix, and its answer to a bad key is told apart", async () => {
    const { models } = answering(() =>
      Response.json({
        data: [{ id: "models/gemini-4-pro-preview" }, { id: "models/gemini-flash" }],
      }),
    )
    const listed = (await models.list(provider("google"))) ?? []
    expect(listed.map((model) => model.id)).toEqual(["gemini-4-pro-preview", "gemini-flash"])
    expect(suggestedModels("google", listed)[0]).toBe("gemini-flash")
    const refusing = answering(() => new Response("{}", { status: 400 })).models
    expect(refusing.list(provider("google"))).rejects.toMatchObject({ key: true })
  })
})
