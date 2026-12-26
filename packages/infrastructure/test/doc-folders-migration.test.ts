/**
 * The doc folders migration on hundreds of random doc trees: docs with children (restricted or
 * not, deleted or not, with text, versions, comments and links or empty), grants to people, teams
 * and workspace roles, personal daily notes. Nobody may gain or lose any role on any item: every
 * person's role on every doc before the migration equals their role on it after, and the folder
 * that replaced a doc gives the same roles as the doc did. The tree keeps its shape and order.
 */
import { afterAll, expect, test } from "bun:test"
import { cp, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  databaseLayer,
  Db,
  migrateDatabase,
  migrationsFolder,
} from "@audit/infrastructure/database"
import { rebuildContainerAccess, rolesOnEntities } from "@audit/infrastructure/persistence/access"
import type { EntityId, UserId } from "@audit/domain/ids"
import { SQL } from "bun"
import { type SQL as Query } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { migrate } from "drizzle-orm/effect-postgres/migrator"
import { Effect, Redacted } from "effect"

const SPACE = "018f0000-0000-7000-8000-000000000001"
const TREES = 300
const SEED = Number(process.env.FOLDER_MIGRATION_SEED ?? 20261226)

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit"
const name = `audit_test_${Bun.randomUUIDv7().replaceAll("-", "")}`
const admin = new SQL(adminUrl)
const cleanup: Array<() => Promise<unknown>> = []
const dialect = new PgDialect()

afterAll(async () => {
  for (const step of cleanup.toReversed()) await step()
  await admin.close()
})

/** Deterministic PRNG so a failing seed reproduces. */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const ROLES = ["viewer", "commenter", "editor", "manager"] as const
const WORKSPACE_ROLES = ["owner", "admin", "member", "guest"] as const

/** The `user item` pairs whose role differs, as `user item: before → after`. */
const diff = (a: Map<string, string>, b: Map<string, string>) =>
  [...new Set([...a.keys(), ...b.keys()])]
    .filter((key) => a.get(key) !== b.get(key))
    .map((key) => `${key}: ${a.get(key) ?? "none"} → ${b.get(key) ?? "none"}`)

interface Doc {
  readonly id: string
  readonly parent: string
  readonly parentDoc: string | null
  readonly position: string
  readonly restricted: boolean
  readonly deleted: boolean
  readonly text: boolean
  readonly personalOwner: string | null
  readonly dailyFolder: boolean
  readonly dailyDate: string | null
}

test("nobody gains or loses a role on any item, and every tree keeps its shape", async () => {
  // Every migration before this one: a database as the release before folders left it.
  const migrations = (await readdir(migrationsFolder)).toSorted()
  const folders = migrations.find((entry) => entry.endsWith("_doc_folders"))
  expect(folders).toBeDefined()
  const previous = await mkdtemp(join(tmpdir(), "audit-before-folders-"))
  cleanup.push(() => rm(previous, { recursive: true, force: true }))
  for (const entry of migrations.slice(0, migrations.indexOf(folders!))) {
    await cp(join(migrationsFolder, entry), join(previous, entry), { recursive: true })
  }
  await admin.unsafe(`create database ${name}`)
  cleanup.push(() => admin.unsafe(`drop database if exists ${name} with (force)`))
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  const databaseUrl = Redacted.make(url.toString())
  await Effect.runPromise(
    Effect.flatMap(Effect.service(Db), (db) => migrate(db, { migrationsFolder: previous })).pipe(
      Effect.provide(databaseLayer({ url: databaseUrl, maxConnections: 1 })),
    ),
  )
  const sql = new SQL({ url: url.toString(), max: 1 })
  cleanup.push(() => sql.close())
  const run = <T>(query: Query) => {
    const { sql: text, params } = dialect.sqlToQuery(query)
    return sql.unsafe<T[]>(text, params as string[])
  }

  const next = rng(SEED)
  const pick = <T>(items: ReadonlyArray<T>): T => items[Math.floor(next() * items.length)]!

  // People: one per workspace role, a deactivated member, and two teams.
  const people = [...WORKSPACE_ROLES, "member", "member"].map((role, at) => ({
    id: Bun.randomUUIDv7(),
    role,
    deactivated: at === WORKSPACE_ROLES.length + 1,
  }))
  const teams = [Bun.randomUUIDv7(), Bun.randomUUIDv7()]
  await sql`insert into "user" ${sql(people.map((p, at) => ({ id: p.id, name: `P${at}`, email: `p${at}@x.test` })))}`
  await sql`insert into entities ${sql([
    ...people.map((p, at) => ({ id: p.id, type: "user", title: `P${at}` })),
    ...teams.map((id, at) => ({ id, type: "team", title: `T${at}` })),
  ])}`
  await sql`insert into user_profiles ${sql(
    people.map((p, at) => ({
      user_id: p.id,
      display_name: `P${at}`,
      deactivated_at: p.deactivated ? new Date() : null,
    })),
  )}`
  await sql`insert into workspace_members ${sql(people.map((p) => ({ user_id: p.id, role: p.role })))}`
  await sql`insert into teams ${sql(teams.map((id, at) => ({ id, name: `T${at}`, slug: `t${at}`, kind: "workspace" })))}`
  await sql`insert into team_members ${sql(
    people.filter(() => next() < 0.5).map((p) => ({ team_id: pick(teams), user_id: p.id })),
  )}`

  // Random trees in the space, parents before children.
  const docs: Doc[] = []
  for (let tree = 0; tree < TREES; tree++) {
    const owner = next() < 0.1 ? pick(people).id : null
    const count = 1 + Math.floor(next() * 8)
    const inTree: Doc[] = []
    for (let at = 0; at < count; at++) {
      const parentDoc = at === 0 ? null : next() < 0.85 ? pick(inTree).id : null
      const daily = owner !== null && at === 0
      const doc: Doc = {
        id: Bun.randomUUIDv7(),
        parent: parentDoc ?? SPACE,
        parentDoc,
        // Random keys in byte order, duplicates and all.
        position: `${"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"[1 + Math.floor(next() * 61)]}${"VW"[Math.floor(next() * 2)]}`,
        restricted: owner !== null || next() < 0.3,
        deleted: next() < 0.1,
        text: !daily && next() < 0.5,
        personalOwner: owner,
        dailyFolder: daily,
        dailyDate: owner !== null && !daily ? `2026-12-${String(1 + at).padStart(2, "0")}` : null,
      }
      inTree.push(doc)
      docs.push(doc)
    }
  }
  await sql`insert into entities ${sql(
    docs.map((doc) => ({
      id: doc.id,
      type: "doc",
      title: `D${doc.id.slice(-6)}`,
      parent_id: doc.parent,
      restricted: doc.restricted,
      deleted_at: doc.deleted ? new Date() : null,
    })),
  )}`
  await sql`insert into docs ${sql(
    docs.map((doc) => ({
      id: doc.id,
      parent_doc_id: doc.parentDoc,
      position: doc.position,
      content: doc.text
        ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] }
        : null,
      content_text: doc.text ? "x" : "",
      personal_owner_id: doc.personalOwner,
      daily_folder: doc.dailyFolder,
      daily_date: doc.dailyDate,
    })),
  )}`
  // What keeps an empty doc a note: a version, a comment or a link to it.
  for (const doc of docs) {
    const roll = next()
    if (roll < 0.05) {
      await sql`insert into doc_versions (doc_id, version, snapshot, content, kind)
          values (${doc.id}, 1, ${new Uint8Array([0])}, ${{ type: "doc" }}, 'named')`
    } else if (roll < 0.1) {
      const comment = Bun.randomUUIDv7()
      await sql`insert into entities (id, type, title, parent_id) values (${comment}, 'comment', '', ${doc.id})`
      await sql`insert into comments (id, target_id, author_id, body)
          values (${comment}, ${doc.id}, ${people[0]!.id}, ${{ type: "doc" }})`
    } else if (roll < 0.15) {
      await sql`insert into "references" (source_id, target_id, kind)
          values (${pick(docs).id}, ${doc.id}, 'wikilink')`
    }
  }
  // Grants: personal items to their owner only; others to people, teams and roles.
  interface Grant {
    readonly resource_id: string
    readonly principal_type: "user" | "team" | "role"
    readonly principal_id: string | null
    readonly principal_role: string | null
    readonly role: string
  }
  const grants = docs.flatMap((doc): Grant[] =>
    doc.personalOwner !== null
      ? [
          {
            resource_id: doc.id,
            principal_type: "user",
            principal_id: doc.personalOwner,
            principal_role: null,
            role: "manager",
          },
        ]
      : Array.from({ length: Math.floor(next() * 3) }, () => {
          const kind = pick(["user", "team", "role"] as const)
          return {
            resource_id: doc.id,
            principal_type: kind,
            principal_id: kind === "user" ? pick(people).id : kind === "team" ? pick(teams) : null,
            principal_role: kind === "role" ? pick(WORKSPACE_ROLES) : null,
            role: pick(ROLES),
          }
        }),
  )
  const unique = new Map(
    grants.map((g) => [`${g.resource_id}${g.principal_id}${g.principal_role}`, g]),
  )
  await sql`insert into access_entries ${sql([...unique.values()])}`
  await sql`select entities_access_path_rebuild()`
  for (const statement of rebuildContainerAccess({})) await run(statement)

  const userIds = people.map((p) => p.id as UserId)
  const docIds = docs.map((doc) => doc.id as EntityId)
  const roles = async () =>
    new Map(
      (
        await run<{ user_id: string; entity_id: string; role: string }>(
          rolesOnEntities(userIds, docIds),
        )
      ).map((row) => [`${row.user_id} ${row.entity_id}`, row.role]),
    )
  // The new access rule reads `folders`, which does not exist yet: an empty stand-in, the same
  // as no folder at all, in this session only.
  await sql`create temporary table folders (id uuid, personal_owner_id uuid)`
  const before = await roles()
  await sql`drop table pg_temp.folders`

  await Effect.runPromise(migrateDatabase(databaseUrl))
  const after = await roles()

  // Same role for everyone on every doc, deleted ones included.
  expect(diff(before, after)).toEqual([])

  // The shape: what each doc became, and where its children went.
  const rows = await sql<
    Array<{ id: string; type: string; parent_id: string; position: string }>
  >`select e.id, e.type, e.parent_id, coalesce(d.position, f.position) as position
      from entities e left join docs d on d.id = e.id left join folders f on f.id = e.id
      where e.type in ('doc', 'folder')`
  const byId = new Map(rows.map((row) => [row.id, row]))
  const parents = new Set(docs.flatMap((doc) => (doc.parentDoc === null ? [] : [doc.parentDoc])))
  /** The folder an old doc with children became: itself, or the folder holding its note. */
  const folderOf = (id: string) => {
    const row = byId.get(id)!
    return row.type === "folder" ? row.id : row.parent_id
  }
  const folderRoles = new Map<string, string>()
  for (const doc of docs) {
    const row = byId.get(doc.id)!
    expect(byId.get(row.parent_id)?.type ?? "space").not.toBe("doc")
    if (doc.parentDoc !== null && !(parents.has(doc.id) && row.type === "doc")) {
      expect(row.parent_id).toBe(folderOf(doc.parentDoc))
    }
    if (!parents.has(doc.id) && !doc.dailyFolder) expect(row.type).toBe("doc")
    if (row.type === "doc" && (parents.has(doc.id) || doc.dailyFolder)) {
      // A note inside its new folder, first, and the folder where the doc was.
      const folder = byId.get(row.parent_id)!
      expect(folder.type).toBe("folder")
      expect(folder.position).toBe(doc.position)
      for (const sibling of rows.filter((other) => other.parent_id === folder.id)) {
        if (sibling.id !== doc.id) expect(row.position < sibling.position).toBe(true)
      }
      for (const userId of userIds) {
        folderRoles.set(`${userId} ${folder.id}`, before.get(`${userId} ${doc.id}`) ?? "none")
      }
    }
  }
  // The folder that took a doc's place gives everyone the role the doc gave.
  const folderIds = [...new Set([...folderRoles.keys()].map((key) => key.split(" ")[1]!))]
  const onFolders = new Map(
    (
      await run<{ user_id: string; entity_id: string; role: string }>(
        rolesOnEntities(userIds, folderIds as EntityId[]),
      )
    ).map((row) => [`${row.user_id} ${row.entity_id}`, row.role]),
  )
  const expected = new Map([...folderRoles].filter(([, role]) => role !== "none"))
  expect(diff(expected, onFolders)).toEqual([])
}, 120_000)
