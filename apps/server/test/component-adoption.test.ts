/**
 * Adopting a built-in feature's data into the bundled component that replaces it, with a made-up
 * feature, `memo`: its table lived in `public` until a core migration moved it into
 * `component_memo`. The adoption stores the package as the system's, records the migration the move
 * stood in for with its real hash, runs the later ones, and leaves the schema exactly as a fresh
 * install of the same package makes it. A database nobody set up has nothing to adopt: what the
 * core migration made goes, unless someone's data may be in it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { adoptBundledComponents, type Adoption } from "@audit/application/components/adoption"
import { sha256Hex } from "@audit/application/components/package"
import { ComponentSchemas } from "@audit/application/components/ports"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { setupWorkspace } from "@audit/testkit/fixtures"
import { TrailStore } from "@audit/application/trail"
import { Effect, Exit, ManagedRuntime } from "effect"
import { mkdir } from "node:fs/promises"
import pkg from "../package.json" with { type: "json" }
import { makeAdoptionLayer } from "../src/composition/layers.ts"
import { buildCustom } from "./component-helpers.ts"

/** What the feature's table was, and what the component's first migration makes. */
const BASELINE = `create table memos (
  id uuid primary key,
  body text not null,
  created_at timestamptz not null default now()
);
create index memos_created_at on memos (created_at);
`
/** The baseline with its table in `schema`, as the feature's own migration made it. */
const inSchema = (schema: string) =>
  BASELINE.replace("table memos", `table ${schema}.memos`).replace("on memos", `on ${schema}.memos`)

const LATER = `alter table memos add column tag text;\n`

/** The core migration that retires the feature: a schema, the move, usage for the app. */
const CORE_MOVE = `
  create schema component_memo;
  alter table public.memos set schema component_memo;
  grant usage on schema component_memo to audit_app;
`

const SERVER = `export default { activate: async () => {} }\n`

const buildMemo = (outDir: string) =>
  buildCustom(
    outDir,
    "memo",
    SERVER,
    { migrations: "migrations", server: "server.js" },
    { "migrations/0001_init.sql": BASELINE, "migrations/0002_tag.sql": LATER },
  )

/** The component schema's shape, comparable between two databases. */
const shapeOf = async (db: TestDatabase) => ({
  columns: await db.superuser`
    select table_name, column_name, data_type, is_nullable, column_default
    from information_schema.columns where table_schema = 'component_memo'
    order by table_name, column_name`,
  indexes: await db.superuser`
    select tablename, indexname, indexdef from pg_indexes where schemaname = 'component_memo'
    order by indexname`,
  constraints: await db.superuser`
    select conname, pg_get_constraintdef(c.oid) as definition
    from pg_constraint c join pg_namespace n on n.oid = c.connamespace
    where n.nspname = 'component_memo' order by conname`,
  grants: await db.superuser`
    select table_name, privilege_type from information_schema.role_table_grants
    where table_schema = 'component_memo' and grantee = 'audit_app'
    order by table_name, privilege_type`,
})

let upgraded: TestDatabase
let fresh: TestDatabase
let adoption: Adoption
const MEMO_ID = "0190a0b1-0000-7000-8000-000000000001"

const adopt = (db: TestDatabase, adoptions: ReadonlyArray<Adoption>) => {
  // Safe mode too: the data becomes the component's whether or not components run.
  const runtime = ManagedRuntime.make(makeAdoptionLayer({ ...db.config, components: false }))
  return runtime
    .runPromise(adoptBundledComponents(adoptions, pkg.version))
    .finally(() => runtime.dispose())
}

beforeAll(async () => {
  ;[upgraded, fresh] = await Promise.all([makeTestDatabase(), makeTestDatabase()])
  for (const db of [upgraded, fresh]) await mkdir(db.config.componentsDir, { recursive: true })
  await buildMemo(upgraded.config.componentsDir)
  await buildMemo(fresh.config.componentsDir)
  adoption = {
    componentId: "memo",
    baseline: ["0001_init.sql"],
    enabled: "select exists (select 1 from component_memo.memos) as enabled",
  }
  // The feature as an older version left it, with data, then the core migration moving it.
  await upgraded.superuser.unsafe(inSchema("public"))
  await upgraded.superuser`insert into public.memos (id, body) values (${MEMO_ID}, 'kept')`
  await upgraded.superuser.unsafe(CORE_MOVE)
  await setupWorkspace(upgraded)
}, 120_000)

afterAll(() => Promise.all([upgraded.drop(), fresh.drop()]), 60_000)

test("the component takes over the moved data once, as the system's, enabled by its rule", async () => {
  expect(await adopt(upgraded, [adoption])).toEqual(["memo"])
  expect(await adopt(upgraded, [adoption])).toEqual([])

  const [row] = await upgraded.superuser`
    select status, source, installed_by, version from public.components where id = 'memo'`
  expect(row).toEqual({
    status: "enabled",
    source: "bundled",
    installed_by: null,
    version: "1.0.0",
  })
  const migrations = await upgraded.superuser`
    select name, hash from public.component_migrations where component_id = 'memo' order by name`
  expect(migrations).toEqual([
    { name: "0001_init.sql", hash: sha256Hex(BASELINE) },
    { name: "0002_tag.sql", hash: sha256Hex(LATER) },
  ])
  // The data stayed, and the later migration ran over it.
  expect(await upgraded.superuser`select body, tag from component_memo.memos`).toEqual([
    { body: "kept", tag: null },
  ])
  // One audit entry by the system, for the run that adopted, none for the one that found it.
  const entries = await upgraded.superuser`
    select actor_type, actor_id, meta->>'system' as system, meta->'details' as details
    from trail_events where action = 'component.adopted'`
  expect(entries).toEqual([
    {
      actor_type: "system",
      actor_id: null,
      system: "components",
      details: {
        componentId: "memo",
        version: "1.0.0",
        sha256: expect.any(String),
        baseline: ["0001_init.sql"],
      },
    },
  ])
}, 60_000)

test("an upgraded database and a fresh install end in the same schema", async () => {
  // A fresh install: nothing moved, so every migration of the package runs.
  await fresh.superuser`
    insert into public.components (id, version, name, manifest, package, sha256, size, status, source)
    values ('memo', '1.0.0', 'Memo', '{}', '\\x00', 'x', 1, 'disabled', 'bundled')`
  const runtime = ManagedRuntime.make(makeAdoptionLayer({ ...fresh.config, components: false }))
  await runtime
    .runPromise(
      Effect.gen(function* () {
        return yield* (yield* ComponentSchemas).migrate("memo", [
          { name: "0001_init.sql", sql: BASELINE, hash: sha256Hex(BASELINE) },
          { name: "0002_tag.sql", sql: LATER, hash: sha256Hex(LATER) },
        ])
      }),
    )
    .finally(() => runtime.dispose())
  const [before, after] = await Promise.all([shapeOf(upgraded), shapeOf(fresh)])
  expect(before.columns.length).toBeGreaterThan(0)
  expect(before).toEqual(after)
}, 60_000)

test("a component with nothing to take over starts disabled, and one missing its bundle stops the start", async () => {
  const empty = await makeTestDatabase()
  try {
    await mkdir(empty.config.componentsDir, { recursive: true })
    await buildMemo(empty.config.componentsDir)
    await setupWorkspace(empty)
    await empty.superuser.unsafe(`create schema component_memo; ${inSchema("component_memo")}`)
    expect(await adopt(empty, [adoption])).toEqual(["memo"])
    const [row] = await empty.superuser`select status from public.components where id = 'memo'`
    expect(row).toEqual({ status: "disabled" })
    await expect(adopt(empty, [{ ...adoption, componentId: "other" }])).rejects.toThrow(
      "No other-<version>.zip is in the bundled components folder",
    )
  } finally {
    await empty.drop()
  }
}, 120_000)

test("without the schema the core migration made, nothing is adopted, set up or not", async () => {
  const bare = await makeTestDatabase()
  try {
    await mkdir(bare.config.componentsDir, { recursive: true })
    await buildMemo(bare.config.componentsDir)
    expect(await adopt(bare, [adoption])).toEqual([])
    await setupWorkspace(bare)
    expect(await adopt(bare, [adoption])).toEqual([])
    expect(await bare.superuser`select id from public.components`).toEqual([])
    expect(
      await bare.superuser`select 1 from pg_namespace where nspname = 'component_memo'`,
    ).toEqual([])
  } finally {
    await bare.drop()
  }
}, 120_000)

test("on a database nobody set up, what the core migration made goes unless someone's data may be in it", async () => {
  const unset = await makeTestDatabase()
  const schema = async () =>
    (await unset.superuser`select 1 from pg_namespace where nspname = 'component_memo'`).length
  const recreate = () =>
    unset.superuser.unsafe(`create schema component_memo; ${inSchema("component_memo")}`)
  try {
    await mkdir(unset.config.componentsDir, { recursive: true })
    await buildMemo(unset.config.componentsDir)
    // Empty, as a fresh install's migrations leave it: dropped, and no row written.
    await recreate()
    await unset.superuser`
      insert into public.entity_types (type, component_id) values ('memo', 'memo')`
    expect(await adopt(unset, [adoption])).toEqual([])
    expect(await schema()).toBe(0)
    expect(await unset.superuser`select type from public.entity_types where type = 'memo'`).toEqual(
      [],
    )
    expect(await unset.superuser`select id from public.components`).toEqual([])

    // A row in its tables (a restore under way): kept, nothing written.
    await recreate()
    await unset.superuser`insert into component_memo.memos (id, body) values (${MEMO_ID}, 'restored')`
    expect(await adopt(unset, [adoption])).toEqual([])
    expect(await unset.superuser`select body from component_memo.memos`).toEqual([
      { body: "restored" },
    ])
    expect(await unset.superuser`select id from public.components`).toEqual([])
    await unset.superuser`delete from component_memo.memos`

    // An audit entry, a person, a package of someone's: kept too.
    await unset.superuser`
      insert into public.components (id, version, name, manifest, package, sha256, size, status, source)
      values ('other', '1.0.0', 'Other', '{}', '\\x00', 'x', 1, 'disabled', 'upload')`
    expect(await adopt(unset, [adoption])).toEqual([])
    expect(await schema()).toBe(1)
    await unset.superuser`delete from public.components`
    await setupWorkspace(unset)
    await unset.superuser`delete from public.workspace`
    expect(await adopt(unset, [adoption])).toEqual([])
    expect(await schema()).toBe(1)
    expect(await unset.superuser`select id from public.components`).toEqual([])
  } finally {
    await unset.drop()
  }
}, 120_000)

test("an audit entry lost to a crash right after the adoption is written at the next start", async () => {
  const crashed = await makeTestDatabase()
  try {
    await mkdir(crashed.config.componentsDir, { recursive: true })
    const file = await buildMemo(crashed.config.componentsDir)
    await setupWorkspace(crashed)
    await crashed.superuser.unsafe(`create schema component_memo; ${inSchema("component_memo")}`)
    const memoAdoption = { ...adoption, bundle: file }
    // The process dies as it writes the entry: the adoption's own transaction has committed.
    const runtime = ManagedRuntime.make(makeAdoptionLayer({ ...crashed.config, components: false }))
    const exit = await runtime
      .runPromise(
        Effect.gen(function* () {
          const trail = yield* TrailStore
          const dying = TrailStore.of({ ...trail, append: () => Effect.die("crash") })
          return yield* adoptBundledComponents([memoAdoption], pkg.version).pipe(
            Effect.provideService(TrailStore, dying),
            Effect.exit,
          )
        }),
      )
      .finally(() => runtime.dispose())
    expect(Exit.isFailure(exit)).toBe(true)
    const [row] = await crashed.superuser`
      select adopted_at is not null as adopted from public.components where id = 'memo'`
    expect(row).toEqual({ adopted: true })

    expect(await adopt(crashed, [memoAdoption])).toEqual([])
    expect(await adopt(crashed, [memoAdoption])).toEqual([])
    const entries = await crashed.superuser`
      select meta->'details'->>'componentId' as id, meta->'details'->>'version' as version
      from trail_events where action = 'component.adopted'`
    expect(entries).toEqual([{ id: "memo", version: "1.0.0" }])
  } finally {
    await crashed.drop()
  }
}, 120_000)

test("someone else's package holding the id is refused loudly, and the start goes on", async () => {
  const held = await makeTestDatabase()
  try {
    await mkdir(held.config.componentsDir, { recursive: true })
    await buildMemo(held.config.componentsDir)
    await held.superuser.unsafe(`create schema component_memo; ${inSchema("component_memo")}`)
    await held.superuser`
      insert into public.components (id, version, name, manifest, package, sha256, size, status, source)
      values ('memo', '0.1.0', 'Memo', '{}', '\\x00', 'x', 1, 'enabled', 'upload')`
    const memoAdoption = adoption
    expect(await adopt(held, [memoAdoption])).toEqual([])
    expect(await adopt(held, [memoAdoption])).toEqual([])
    const [row] = await held.superuser`
      select status, source, adopted_at, last_error from public.components where id = 'memo'`
    expect(row).toMatchObject({ status: "disabled", source: "upload", adopted_at: null })
    expect(row?.last_error).toContain("only its bundled component may take over")
    const entries = await held.superuser`
      select meta->'details'->>'componentId' as id from trail_events
      where action = 'component.adoption_refused'`
    expect(entries).toEqual([{ id: "memo" }])
  } finally {
    await held.drop()
  }
}, 120_000)
