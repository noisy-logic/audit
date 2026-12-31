/**
 * The bundled assistant's lifecycle on a real server, after it adopted the built-in assistant's
 * place: on a fresh workspace it starts disabled and no request reaches a provider; enabled, AI is
 * there only once a provider is set and AI is on; disabled, none of it answers and core's search
 * works without it; uninstalled and installed again it finds its conversations and its key;
 * `COMPONENTS=false` keeps the data and runs none of it; a start that died between the core
 * migration and the adoption adopts on the next, sealing the moved keys for the component and
 * giving the moved digests their delegation; purged, it takes its tables, secrets and
 * notifications and nothing else, and only the store brings it back, empty; two servers starting
 * at once on an upgraded workspace adopt it once.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createDoc } from "@audit/application/docs/commands"
import { createProject } from "@audit/application/projects/commands"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import type { EntityId } from "@audit/domain/ids"
import { makeSecrets } from "@audit/infrastructure/crypto"
import { parseComponentPrivateHosts } from "@audit/infrastructure/config"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { client, freePort, signIn, spawnServer } from "@audit/server/test/component-helpers.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Effect } from "effect"
import { readdir } from "node:fs/promises"
import { eventsOf, scriptedModel } from "./support/model.ts"

// A real server, restarts and pg-boss polling.
setDefaultTimeout(120_000)

const BASE = "/api/components/assistant"
const model = scriptedModel()
let models: Bun.Server<undefined>
let db: TestDatabase
let running: RunningServer | undefined
let api: ReturnType<typeof client>
let owner: Person
let ben: Person
let ownerCookie: string
let benCookie: string
let providerId: string
let conversationId: string

const start = async (components = true) => {
  const port = freePort()
  const origin = `http://localhost:${port}`
  running = await startServer(
    {
      ...db.config,
      port,
      url: new URL(origin),
      components,
      componentPrivateHosts: await Effect.runPromise(
        parseComponentPrivateHosts(`assistant=127.0.0.1:${models.port}`),
      ),
    },
    { gracefulStopMs: 500 },
  )
  await running.componentsStarted
  api = client(origin)
  ownerCookie = await signIn(origin, owner.email)
  benCookie = await signIn(origin, ben.email)
}

const stop = async () => {
  await running?.stop()
  running = undefined
}

const status = async () =>
  (await db.superuser`select status from public.components where id = 'assistant'`)[0]?.status as
    | string
    | undefined

const admin = (action: string) =>
  action === "enable"
    ? api.confirmed(`/api/admin/components/assistant/enable`, ownerCookie)
    : api.post(`/api/admin/components/assistant/${action}`, ownerCookie)

const json = async <A>(response: Response): Promise<A> => {
  const text = await response.text()
  if (!response.ok) throw new Error(`${response.status}: ${text}`)
  return JSON.parse(text) as A
}

/** Ben's conversations by title, or the status that refused him. */
const conversationsOfBen = async () => {
  const response = await api.get(`${BASE}/conversations`, benCookie)
  if (response.status !== 200) return response.status
  return ((await response.json()) as ReadonlyArray<{ title: string }>).map((c) => c.title).sort()
}

/** The provider's connection check: what the model server saw as its key. */
const keySent = async () => {
  const before = model.authorizations.length
  const checked = await json<{ ok: boolean }>(
    await api.post(`${BASE}/admin/providers/${providerId}/test`, ownerCookie),
  )
  expect(checked.ok).toBe(true)
  return model.authorizations.slice(before).at(-1)
}

const entityCounts = async () =>
  Object.fromEntries(
    (
      await db.superuser`
        select type, count(*)::int as n from public.entities group by type order by type`
    ).map((row: { type: string; n: number }) => [row.type, row.n]),
  )

beforeAll(async () => {
  models = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: model.handle })
  db = await makeTestDatabase()
  owner = await setupWorkspace(db)
  ben = await addPerson(db, owner, "Ben", "member")
  await start()
}, 120_000)

afterAll(async () => {
  await stop()
  await db?.drop()
  models?.stop(true)
})

describe("the adopted assistant", () => {
  test("starts disabled on a fresh workspace; enabled, AI is there once a provider answers and AI is on", async () => {
    expect(await status()).toBe("disabled")
    expect((await api.get(`${BASE}/availability`, benCookie)).status).toBe(404)
    expect(model.authorizations).toEqual([])

    expect((await admin("enable")).status).toBe(200)
    expect(await json(await api.get(`${BASE}/availability`, benCookie))).toMatchObject({
      available: false,
      reason: "off",
    })
    providerId = (
      await json<{ id: string }>(
        await api.post(`${BASE}/admin/providers`, ownerCookie, {
          kind: "openai_compatible",
          name: "Local",
          baseUrl: `http://127.0.0.1:${models.port}/v1`,
          apiKey: "sk-local-1234",
          chatModel: "local-chat",
          embeddingModel: "",
          embeddingDimensions: 0,
        }),
      )
    ).id
    await json(
      await api.put(`${BASE}/admin/settings`, ownerCookie, {
        enabled: true,
        defaultProviderId: providerId,
        embeddingProviderId: null,
        allowedRoles: ["owner", "admin", "member"],
        monthlyTokenBudget: null,
        conversationRetentionDays: 90,
        features: {
          assistant: true,
          semantic_search: false,
          summaries: false,
          doc_upkeep: false,
          editor: false,
          chat: false,
          board: false,
        },
        generativeUi: false,
      }),
    )
    expect(await json(await api.get(`${BASE}/availability`, benCookie))).toMatchObject({
      available: true,
      reason: null,
    })
    conversationId = (
      await json<{ id: string }>(
        await api.post(`${BASE}/conversations`, benCookie, { title: "Zebrafinch plans" }),
      )
    ).id
    model.script.push({ text: "Zebrafinch answer." })
    const turn = await api.post(`${BASE}/conversations/${conversationId}/messages`, benCookie, {
      text: "Hello",
    })
    expect(turn.status).toBe(200)
    expect(JSON.stringify(await eventsOf(turn))).toContain("Zebrafinch answer.")
    expect(await keySent()).toBe("Bearer sk-local-1234")
  })

  test("disabled, none of it answers and core's search works without it; enabled, all is back", async () => {
    expect((await admin("disable")).status).toBe(200)
    expect(await conversationsOfBen()).toBe(404)
    expect((await api.get(`${BASE}/availability`, benCookie)).status).toBe(404)
    const search = await api.get(`/api/search?q=${encodeURIComponent("Zebrafinch")}`, benCookie)
    expect(search.status).toBe(200)

    expect((await admin("enable")).status).toBe(200)
    expect(await conversationsOfBen()).toEqual(["Zebrafinch plans"])
  })

  test("uninstalled and installed again, it finds its conversations and its key", async () => {
    expect((await admin("uninstall")).status).toBe(200)
    expect(await status()).toBe("uninstalled")
    expect(await conversationsOfBen()).toBe(404)

    const [file = ""] = (await readdir(db.config.componentsDir)).filter((name) =>
      name.startsWith("assistant-"),
    )
    expect((await api.install(file, ownerCookie)).status).toBe(200)
    expect(await status()).toBe("enabled")
    expect(await conversationsOfBen()).toEqual(["Zebrafinch plans"])
    expect(await keySent()).toBe("Bearer sk-local-1234")
  })

  test("with COMPONENTS=false its data stays, none of it runs and no provider is asked", async () => {
    const rows = async () =>
      (
        await db.superuser`
          select (select count(*)::int from component_assistant.ai_conversations) as conversations,
            (select count(*)::int from component_assistant.ai_messages) as messages,
            (select count(*)::int from public.component_secrets where component_id = 'assistant')
              as secrets`
      )[0]
    const before = await rows()
    const asked = model.authorizations.length
    await stop()
    await start(false)
    expect(await status()).toBe("enabled")
    expect(await conversationsOfBen()).toBe(404)
    expect(await rows()).toEqual(before)
    expect(model.authorizations.length).toBe(asked)
    await stop()
    await start()
    expect(await conversationsOfBen()).toEqual(["Zebrafinch plans"])
  })

  test("a start that died between the core migration and the adoption adopts on the next, with the moved keys and digests", async () => {
    const project = await runAs(db, owner.actor)(createProject.execute({ name: "Zebrafinch" }))
    const [channel] = await db.superuser`
      select c.id from public.channels c where c.project_id = ${project.id} limit 1`
    await stop()
    // The adoption is one transaction: a crash in it leaves what the core migration left, the
    // keys sealed for core and the digests without their delegation, and no component row.
    await db.superuser`delete from public.components where id = 'assistant'`
    // The component's own migrations came after the move: the core left the table without them.
    await db.superuser`alter table component_assistant.ai_user_preferences drop column enabled`
    await db.superuser`alter table component_assistant.ai_providers drop column models`
    const sealed = await Effect.runPromise(
      makeSecrets(db.config.secretKey).seal("ai-key", "sk-moved-5678"),
    )
    await db.superuser`
      create table component_assistant.moved_provider_keys (
        provider_id uuid primary key, key_ciphertext text not null, key_nonce text not null)`
    await db.superuser`
      insert into component_assistant.moved_provider_keys
      values (${providerId}, ${sealed.ciphertext}, ${sealed.nonce})`
    await db.superuser`
      create table component_assistant.moved_digests (
        project_id uuid primary key, enabled_by uuid not null, channel_id uuid not null)`
    await db.superuser`
      insert into component_assistant.moved_digests
      values (${project.id}, ${owner.userId}, ${channel?.id})`

    await start()
    expect(await status()).toBe("enabled")
    const migrations = await db.superuser`
      select name from public.component_migrations where component_id = 'assistant' order by name`
    expect(migrations.map((row: { name: string }) => row.name)).toEqual([
      "0001_assistant.sql",
      "0002_personal_switch.sql",
      "0003_provider_models.sql",
    ])
    expect(
      await db.superuser`
        select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'component_assistant' and relname like 'moved_%'`,
    ).toEqual([])
    expect(await conversationsOfBen()).toEqual(["Zebrafinch plans"])
    expect(await keySent()).toBe("Bearer sk-moved-5678")
    // The key is sealed for the component alone: the core purpose no longer opens it.
    const [secret] = await db.superuser`
      select ciphertext, nonce from public.component_secrets
      where component_id = 'assistant' and name = ${`provider.${providerId}`}`
    expect(JSON.stringify(secret)).not.toContain("sk-moved")
    expect(
      await Effect.runPromise(
        Effect.exit(makeSecrets(db.config.secretKey).open("ai-key", secret)),
      ).then((exit) => exit._tag),
    ).toBe("Failure")
    expect(await json(await api.get(`${BASE}/projects/${project.id}/digest`, ownerCookie))).toEqual(
      { enabled: true, channelId: channel?.id, enabledBy: owner.userId },
    )
    const [delegation] = await db.superuser`
      select d.user_id, d.purpose, d.revoked_at from public.component_delegations d
      join component_assistant.ai_digests g on g.delegation_id = d.id::text
      where g.project_id = ${project.id}`
    expect(delegation).toEqual({
      user_id: owner.userId,
      purpose: "Weekly digest of Zebrafinch",
      revoked_at: null,
    })
  })

  test("purged, it takes its tables, secrets and notifications and nothing else; only the store brings it back, empty", async () => {
    await runAs(
      db,
      owner.actor,
    )(createDoc.execute({ parentId: WORKSPACE_SPACE_ID as EntityId, title: "Zebrafinch notes" }))
    await db.superuser`
      insert into public.notifications (user_id, kind, payload, group_key)
      values (${ben.userId}, 'assistant:proposal', '{}'::jsonb, 'component:assistant:proposal:x')`
    const before = await entityCounts()
    const others = async () =>
      (
        await db.superuser`
          select count(*)::int as n from public.notifications where kind not like 'assistant:%'`
      )[0]?.n as number
    const otherNotifications = await others()

    expect((await admin("uninstall")).status).toBe(200)
    const purged = await api.post("/api/admin/components/assistant/purge", ownerCookie, {
      confirm: "assistant",
    })
    expect(purged.status).toBe(200)

    expect(await entityCounts()).toEqual(before)
    expect(await others()).toBe(otherNotifications)
    expect(
      await db.superuser`select kind from public.notifications where kind like 'assistant:%'`,
    ).toEqual([])
    expect(
      await db.superuser`select 1 from public.component_secrets where component_id = 'assistant'`,
    ).toEqual([])
    expect(
      await db.superuser`select 1 from pg_namespace where nspname = 'component_assistant'`,
    ).toEqual([])

    await stop()
    await start()
    expect(await status()).toBeUndefined()
    expect((await api.installOfficial("assistant", ownerCookie)).status).toBe(200)
    expect(await conversationsOfBen()).toEqual([])
    expect(await json(await api.get(`${BASE}/availability`, benCookie))).toMatchObject({
      available: false,
      reason: "off",
    })
  })
})

test("two servers starting at once on an upgraded workspace adopt it once", async () => {
  const fresh = await makeTestDatabase()
  await setupWorkspace(fresh)
  const servers = await Promise.all([spawnServer(fresh.config), spawnServer(fresh.config)])
  try {
    expect(
      await fresh.superuser`select id, status from public.components where id = 'assistant'`,
    ).toEqual([{ id: "assistant", status: "disabled" }])
    const adopted = await fresh.superuser`
      select count(*)::int as n from public.trail_events
      where action = 'component.adopted' and meta -> 'details' ->> 'componentId' = 'assistant'`
    expect(adopted[0]?.n).toBe(1)
    const migrations = await fresh.superuser`
      select name from public.component_migrations where component_id = 'assistant' order by name`
    expect(migrations.map((row: { name: string }) => row.name)).toEqual([
      "0001_assistant.sql",
      "0002_personal_switch.sql",
      "0003_provider_models.sql",
    ])
  } finally {
    await Promise.all(servers.map((server) => server.crash()))
    await fresh.drop()
  }
})
