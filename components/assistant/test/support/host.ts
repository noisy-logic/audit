/**
 * The assistant on the test host: its manifest and migrations, started as the server starts it,
 * with a scripted model server behind `https://models.test` and helpers to stand items of core in
 * the host's memory and to configure the workspace as an owner would.
 */
import { createTestHost, member, readManifest, type TestHost } from "@audit/component-sdk/testing"
import type { ComponentUser } from "@audit/component-sdk/server"
import { expect } from "bun:test"
import { join } from "node:path"
import { createAssistantServer } from "../../src/component.ts"
import { type ScriptedModel, scriptedModel } from "./model.ts"

export { member, type TestHost }

const root = join(import.meta.dir, "../..")
export const MODELS = "https://models.test"
export const API_KEY = "sk-test-secret-key-1234"

export interface World {
  readonly host: TestHost
  readonly model: ScriptedModel
  readonly owner: ComponentUser
  readonly stop: () => Promise<void>
}

export const makeWorld = async (): Promise<World> => {
  const host = await createTestHost({
    manifest: await readManifest(root),
    migrations: join(root, "migrations"),
  })
  const model = scriptedModel()
  host.remote.set(MODELS, model.handle)
  const owner = member("Olga", "owner")
  host.people.add(owner)
  const stop = await host.start(createAssistantServer())
  return { host, model, owner, stop }
}

/** A JSON route as `user`; its status and body. */
export const call = async (
  world: World,
  user: ComponentUser,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) => {
  const response = await world.host.call(user, method, path, body === undefined ? {} : { body })
  const text = await response.text()
  return { status: response.status, body: text === "" ? null : (JSON.parse(text) as unknown) }
}

/** An owner's setup: a provider with chat and embedding models, AI on with every feature. */
export const configure = async (
  world: World,
  overrides: Readonly<Record<string, unknown>> = {},
) => {
  const created = await call(world, world.owner, "POST", "/admin/providers", {
    kind: "openai_compatible",
    name: "Test models",
    baseUrl: `${MODELS}/v1`,
    apiKey: API_KEY,
    chatModel: "test-chat",
    embeddingModel: "test-embed",
    embeddingDimensions: 8,
  })
  expect(created.status).toBe(201)
  const providerId = (created.body as { id: string }).id
  const saved = await call(world, world.owner, "PUT", "/admin/settings", {
    enabled: true,
    defaultProviderId: providerId,
    embeddingProviderId: providerId,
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
    ...overrides,
  })
  expect(saved.status).toBe(200)
  return providerId
}

/**
 * An item of core's in the host's memory (a doc, say): readable by every member unless
 * `restricted`, then only by its creator and those granted it.
 */
export const coreItem = async (
  world: World,
  item: {
    readonly type: string
    readonly title: string
    readonly text: string
    readonly createdBy: string
    readonly restricted?: boolean
  },
) => {
  const id = crypto.randomUUID()
  await world.host.sql`insert into public.entities (id) values (${id})`
  world.host.itemStore.set(id, {
    id,
    type: item.type,
    title: item.title,
    parentId: crypto.randomUUID(),
    restricted: item.restricted ?? false,
    createdBy: item.createdBy,
    createdAt: new Date(),
    updatedAt: new Date(),
    version: 1,
    deleted: false,
    grants: new Map(),
    text: item.text,
  })
  return id
}

/** Runs the jobs the component queued, as the host would. */
export const runJobs = async (world: World) => {
  await world.host.runJobs()
}
