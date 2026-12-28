/**
 * What components reach of core's tables beyond the commands (`ComponentData`): their items and
 * grants, bulk reads filtered by a viewer, and their delegations.
 */
import {
  ComponentData,
  type ItemLinkRow,
  type ItemPrincipal,
  type PersonalTable,
} from "@audit/application/components/ports"
import { componentDelegations } from "@audit/db/schema"
import { type ComponentId, componentSchemaName } from "@audit/domain/components/manifest"
import type { EntityId, ProjectId, UserId } from "@audit/domain/ids"
import type { ResourceRole } from "@audit/domain/roles"
import { desc, eq, type SQL, sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import { Db } from "../database.ts"
import { rolesOnEntities, visibleTo } from "./access.ts"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A column a component names: an identifier, optionally qualified. */
const COLUMN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/

const dialect = new PgDialect()

interface ListedItem {
  readonly id: string
  readonly type: string
  readonly title: string
  readonly parent_id: string | null
  readonly project_id: string | null
  readonly updated_at: Date
}

const toListed = (row: ListedItem) => ({
  id: row.id as EntityId,
  type: row.type,
  title: row.title,
  parentId: row.parent_id as EntityId | null,
  projectId: row.project_id as ProjectId | null,
  updatedAt: row.updated_at,
})

const likeEscape = (text: string) => text.replace(/[\\%_]/g, "\\$&")

/** Ids up to which a statement over an id array stays prepared (`planned`). */
const PREPARED_IDS_MAX = 200

/**
 * `visibleTo` as plain SQL text for a component's own queries: the person's id inlined (checked to
 * be a UUID, so it is a literal and not code), and any constant the condition binds inlined as a
 * quoted literal, so the text needs no parameters of its own.
 */
export const readableCondition = (userId: UserId, column: string): string => {
  if (!UUID.test(userId)) throw new Error("userId is not a member id")
  if (!COLUMN.test(column)) throw new Error(`${column} is not a column name`)
  const query = dialect.sqlToQuery(
    visibleTo(sql.raw(`'${userId}'::uuid`), sql.raw(column)) as never,
  )
  return query.sql.replace(/\$(\d+)/g, (_, index: string) => {
    const value = query.params[Number(index) - 1]
    if (typeof value === "number" || typeof value === "boolean") return String(value)
    if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`
    throw new Error("the readable condition binds a value that cannot be inlined")
  })
}

const principalWhere = (principal: ItemPrincipal) =>
  "userId" in principal
    ? sql`principal_type = 'user' and principal_id = ${principal.userId}::uuid`
    : sql`principal_type = 'team' and principal_id = ${principal.teamId}::uuid`

export const ComponentDataLive = Layer.effect(
  ComponentData,
  Effect.gen(function* () {
    const db = yield* Db
    const rows = <A>(query: SQL) =>
      db.execute(query).pipe(
        Effect.map((result) => result.rows as unknown as ReadonlyArray<A>),
        Effect.orDie,
      )
    const sqlClient = yield* SqlClient.SqlClient
    /**
     * `rows`, unprepared: a statement over an id array a page long is planned for its array each
     * time. Prepared, Postgres would switch to a generic plan after a few runs, one that guesses
     * the array holds 10 ids and scans each link against all of them: seconds instead of tens of
     * milliseconds once the array holds thousands. A short array stays prepared: planning the access
     * checks again each time would cost more than a plan that guessed wrong by little.
     */
    const planned = <A>(query: SQL, ids: number) => {
      if (ids <= PREPARED_IDS_MAX) return rows<A>(query)
      const { sql: text, params } = dialect.sqlToQuery(query)
      return sqlClient
        .unsafe<A & object>(text, params as Array<never>)
        .unprepared.pipe(Effect.orDie) as Effect.Effect<ReadonlyArray<A>>
    }
    /** The declared tables that exist: a component whose migrations never ran has none. */
    const existingTables = (componentId: ComponentId, tables: ReadonlyArray<PersonalTable>) =>
      rows<{ table_name: string; column_name: string }>(
        sql`select table_name, column_name from information_schema.columns
            where table_schema = ${componentSchemaName(componentId)}`,
      ).pipe(
        Effect.map((found) => {
          const present = new Set(found.map((row) => `${row.table_name}.${row.column_name}`))
          return tables.filter(({ table, column }) => present.has(`${table}.${column}`))
        }),
      )
    const tableOf = (componentId: ComponentId, table: string) =>
      sql`${sql.identifier(componentSchemaName(componentId))}.${sql.identifier(table)}`
    return ComponentData.of({
      findItem: (id, { lock }) =>
        rows<{
          id: string
          type: string
          title: string
          parent_id: string | null
          project_id: string | null
          restricted: boolean
          is_container: boolean
          version: number
          component_id: string | null
        }>(sql`
          select e.id, e.type, e.title, e.parent_id, e.project_id, e.restricted, e.is_container,
            e.version, t.component_id
          from entities e join entity_types t on t.type = e.type
          where e.id = ${id}::uuid and e.deleted_at is null
          ${lock ? sql`for update of e` : sql``}`).pipe(
          Effect.map(([row]) =>
            row === undefined
              ? undefined
              : {
                  id: row.id as EntityId,
                  type: row.type,
                  componentId: row.component_id,
                  title: row.title,
                  parentId: row.parent_id as EntityId | null,
                  projectId: row.project_id as ProjectId | null,
                  restricted: row.restricted,
                  container: row.is_container,
                  version: row.version,
                },
          ),
        ),
      ownItemType: (componentId, name) =>
        rows<{ type: string; container: boolean }>(sql`
          select type, container from entity_types
          where component_id = ${componentId} and type in (${`${componentId}:${name}`}, ${name})`).pipe(
          Effect.map(([row]) => row),
        ),
      personalContainers: (userId) =>
        rows<{ id: string }>(sql`
          select e.id from entities e join entity_types t on t.type = e.type
          where t.component_id is not null and e.parent_id is null and e.project_id is null
            and e.deleted_at is null and e.created_by = ${userId}::uuid
            and not exists (select 1 from access_entries ae
              where ae.resource_id = e.id and ae.principal_type = 'team')`).pipe(
          Effect.map((found) => found.map((row) => row.id as EntityId)),
        ),
      titledItems: (componentId, type, titles) =>
        titles.length === 0
          ? Effect.succeed([])
          : rows<{ id: string; title: string }>(sql`
              select e.id, e.title from entities e join entity_types t on t.type = e.type
              where t.component_id = ${componentId} and e.type = ${type}
                and e.deleted_at is null and lower(e.title) = any(${sql.param([...titles])}::text[])`).pipe(
              Effect.map((found) =>
                found.map((row) => ({ id: row.id as EntityId, title: row.title })),
              ),
            ),
      itemDetails: (componentId, ids) =>
        ids.length === 0
          ? Effect.succeed([])
          : rows<{
              id: string
              type: string
              title: string
              parent_id: string | null
              project_id: string | null
              restricted: boolean
              version: number
              created_by: string | null
              created_at: Date
              updated_at: Date
              deleted: boolean
            }>(sql`
              select e.id, e.type, e.title, e.parent_id, e.project_id, e.restricted, e.version,
                e.created_by, e.created_at, e.updated_at, e.deleted_at is not null as deleted
              from entities e join entity_types t on t.type = e.type
              where e.id = any(${sql.param([...ids])}::uuid[]) and t.component_id = ${componentId}`).pipe(
              Effect.map((found) =>
                found.map((row) => ({
                  id: row.id as EntityId,
                  type: row.type,
                  title: row.title,
                  parentId: row.parent_id as EntityId | null,
                  projectId: row.project_id as ProjectId | null,
                  restricted: row.restricted,
                  version: row.version,
                  createdBy: row.created_by as UserId | null,
                  createdAt: new Date(row.created_at),
                  updatedAt: new Date(row.updated_at),
                  deleted: row.deleted,
                })),
              ),
            ),
      setGrant: (id, principal, role, grantedBy) =>
        Effect.gen(function* () {
          yield* rows(
            sql`delete from access_entries where resource_id = ${id}::uuid and ${principalWhere(principal)}`,
          )
          yield* rows(sql`
            insert into access_entries (resource_id, principal_type, principal_id, role, granted_by)
            values (${id}::uuid, ${"userId" in principal ? "user" : "team"},
              ${"userId" in principal ? principal.userId : principal.teamId}::uuid, ${role},
              ${grantedBy}::uuid)`)
        }),
      removeGrant: (id, principal) =>
        rows(
          sql`delete from access_entries where resource_id = ${id}::uuid and ${principalWhere(principal)}`,
        ).pipe(Effect.asVoid),
      itemTexts: (ids) =>
        ids.length === 0
          ? Effect.succeed([])
          : rows<{
              id: string
              type: string
              title: string
              search_text: string
              parent_id: string | null
              project_id: string | null
              restricted: boolean
              deleted: boolean
              replies: ReadonlyArray<{ id: string; text: string }>
              doc_content: unknown
            }>(sql`
              select e.id, e.type, e.title, e.search_text, e.parent_id, e.project_id, e.restricted,
                e.deleted_at is not null as deleted,
                (select d.content from docs d where d.id = e.id) as doc_content,
                coalesce((
                  select json_agg(json_build_object('id', r.id, 'text', re.search_text) order by r.id)
                  from messages r join entities re on re.id = r.id
                  where r.thread_root_id = e.id and re.deleted_at is null
                ), '[]'::json) as replies
              from entities e where e.id = any(${sql.param([...ids])}::uuid[])`).pipe(
              Effect.map((found) =>
                found.map((row) => ({
                  id: row.id as EntityId,
                  type: row.type,
                  title: row.title,
                  text: row.search_text,
                  parentId: row.parent_id as EntityId | null,
                  projectId: row.project_id as ProjectId | null,
                  restricted: row.restricted,
                  deleted: row.deleted,
                  replies: row.replies.map((reply) => ({
                    id: reply.id as EntityId,
                    text: reply.text,
                  })),
                  docContent: row.doc_content,
                })),
              ),
            ),
      itemScan: (after, limit) =>
        rows<{ id: string; type: string }>(sql`
          select e.id, e.type from entities e join entity_types t on t.type = e.type
          where t.searchable and e.deleted_at is null
            ${after === null ? sql`` : sql`and e.id > ${after}::uuid`}
          order by e.id limit ${limit}`).pipe(
          Effect.map((found) => found.map((row) => ({ id: row.id as EntityId, type: row.type }))),
        ),
      readable: (userId, ids) =>
        ids.length === 0
          ? Effect.succeed([])
          : rows<{ id: string }>(sql`
              select r.id from unnest(${sql.param([...ids])}::uuid[]) as r(id)
              where ${visibleTo(userId, sql`r.id`)}`).pipe(
              Effect.map((found) => found.map((row) => row.id as EntityId)),
            ),
      rolesOn: (userId, ids) =>
        ids.length === 0
          ? Effect.succeed([])
          : planned<{ id: string; role: ResourceRole }>(
              sql`
              select r.entity_id as id, r.role from (${rolesOnEntities([userId], ids)}) r
              join entities e on e.id = r.entity_id and e.deleted_at is null`,
              ids.length,
            ).pipe(
              Effect.map((found) =>
                found.map((row) => ({ id: row.id as EntityId, role: row.role })),
              ),
            ),
      readers: (itemId) =>
        rows<{ id: string }>(sql`
          select u.id from "user" u where ${visibleTo(sql`u.id`, sql`${itemId}::uuid`)}`).pipe(
          Effect.map((found) => found.map((row) => row.id as UserId)),
        ),
      projectChannel: (projectId) =>
        rows<{ id: string }>(sql`
          select c.id from channels c join entities e on e.id = c.id
          where c.project_id = ${projectId}::uuid and c.kind = 'public' and e.deleted_at is null
          order by e.created_at limit 1`).pipe(
          Effect.map(([row]) => row?.id as EntityId | undefined),
        ),
      readableCondition,
      references: (userId, ids, direction) =>
        ids.length === 0
          ? Effect.succeed([])
          : rows<{
              source_id: string
              target_id: string | null
              target_key: string | null
              kind: string
            }>(sql`
              select r.source_id, r.target_id, r.target_key, r.kind
              from "references" r
              where ${direction === "from" ? sql`r.source_id` : sql`r.target_id`} = any(${sql.param([...ids])}::uuid[])
                and ${visibleTo(userId, sql`r.source_id`)}
                and (r.target_id is null or ${visibleTo(userId, sql`r.target_id`)})
              order by r.source_id, r.target_id`).pipe(
              Effect.map((found) =>
                found.map((row) => ({
                  sourceId: row.source_id as EntityId,
                  targetId: row.target_id as EntityId | null,
                  targetKey: row.target_key,
                  kind: row.kind,
                })),
              ),
            ),
      tags: (userId, ids) =>
        ids.length === 0
          ? Effect.succeed(new Map())
          : planned<{ entity_id: string; path: string }>(
              sql`
              select et.entity_id, t.path from entity_tags et join tags t on t.id = et.tag_id
              where et.entity_id = any(${sql.param([...ids])}::uuid[])
                and ${visibleTo(userId, sql`et.entity_id`)}
              order by et.entity_id, t.path`,
              ids.length,
            ).pipe(
              Effect.map((found) => {
                const byItem = new Map<EntityId, Array<string>>()
                for (const row of found) {
                  const list = byItem.get(row.entity_id as EntityId) ?? []
                  list.push(row.path)
                  byItem.set(row.entity_id as EntityId, list)
                }
                return byItem
              }),
            ),
      listItems: (userId, query) => {
        const conditions: Array<SQL> = [
          sql`e.deleted_at is null`,
          sql`e.type = any(${sql.param([...query.types])}::text[])`,
        ]
        if (query.projectId !== null) conditions.push(sql`e.project_id = ${query.projectId}::uuid`)
        if (query.under !== null) {
          conditions.push(sql`e.id in (
            -- A per-row probe of the parent_id index (softDeleteTree in entities.ts explains why).
            with recursive subtree(id) as (
              select c.id from entities c where c.parent_id = ${query.under}::uuid
              union all
              select l.id from subtree s cross join lateral (
                select c.id from entities c where c.parent_id = s.id offset 0
              ) l
            ) select id from subtree)`)
        }
        if (query.tag !== null) {
          conditions.push(sql`exists (
            select 1 from entity_tags et join tags tg on tg.id = et.tag_id
            where et.entity_id = e.id
              and (tg.path = ${query.tag} or tg.path like ${`${likeEscape(query.tag)}/%`}))`)
        }
        if (query.updatedFrom !== null) conditions.push(sql`e.updated_at >= ${query.updatedFrom}`)
        if (query.updatedTo !== null) conditions.push(sql`e.updated_at < ${query.updatedTo}`)
        if (query.after !== null) {
          conditions.push(
            sql`(e.updated_at, e.id) < (${query.after.updatedAt}, ${query.after.id}::uuid)`,
          )
        }
        conditions.push(visibleTo(userId, sql`e.id`))
        return rows<ListedItem>(sql`
          select e.id, e.type, e.title, e.parent_id, e.project_id, e.updated_at from entities e
          where ${sql.join(conditions, sql` and `)}
          order by e.updated_at desc, e.id desc limit ${query.limit}`).pipe(
          Effect.map((found) => found.map(toListed)),
        )
      },
      describeItems: (userId, ids) =>
        ids.length === 0
          ? Effect.succeed([])
          : planned<ListedItem>(
              sql`
              select e.id, e.type, e.title, e.parent_id, e.project_id, e.updated_at
              from entities e
              where e.id = any(${sql.param([...ids])}::uuid[]) and ${visibleTo(userId, sql`e.id`)}`,
              ids.length,
            ).pipe(Effect.map((found) => found.map(toListed))),
      // Each end is checked once, however many references reach it: the asked ids first, then
      // the other ends they lead to. Among the asked ids alone, only they are checked, and the
      // links are read source by source in order, so a page stops once it is full and the next
      // starts at its cursor's source instead of reading the links before it again. The rows come
      // out in the port's shape, so the 100,000 of a page are not copied again.
      referencePage: (userId, ids, among, after, limit) => {
        if (ids.length === 0) return Effect.succeed([])
        if (among) {
          return planned<ItemLinkRow>(
            sql`
            with asked as materialized (
              select a.id from unnest(${sql.param([...ids])}::uuid[]) as a(id)
              where ${visibleTo(userId, sql`a.id`)}
            )
            select s.id as "sourceId", l.target_id as "targetId", l.kind
            from (
              select id from asked
              ${after === null ? sql`` : sql`where id >= ${after.sourceId}::uuid`}
              order by id
            ) s
            cross join lateral (
              select distinct r.target_id, r.kind from "references" r
              where r.source_id = s.id and r.target_id in (select id from asked)
            ) l
            ${
              after === null
                ? sql``
                : sql`where (s.id, l.target_id, l.kind) >
                    (${after.sourceId}::uuid, ${after.targetId}::uuid, ${after.kind})`
            }
            order by 1, 2, 3 limit ${limit}`,
            ids.length,
          )
        }
        const cursor =
          after === null
            ? sql``
            : sql`and (r.source_id, r.target_id, r.kind) >
                (${after.sourceId}::uuid, ${after.targetId}::uuid, ${after.kind})`
        return planned<ItemLinkRow>(
          sql`
              with asked as materialized (
                select a.id from unnest(${sql.param([...ids])}::uuid[]) as a(id)
                where ${visibleTo(userId, sql`a.id`)}
              ), links as materialized (
                select r.source_id, r.target_id, r.kind from "references" r
                where r.source_id in (select id from asked) and r.target_id is not null
                union
                select r.source_id, r.target_id, r.kind from "references" r
                where r.target_id in (select id from asked)
              ), ends as materialized (
                select source_id as id from links union select target_id from links
                except select id from asked
              ), readable as materialized (
                select id from asked
                union all
                select n.id from ends n where ${visibleTo(userId, sql`n.id`)}
              )
              select r.source_id as "sourceId", r.target_id as "targetId", r.kind from links r
              where r.source_id in (select id from readable)
                and r.target_id in (select id from readable) ${cursor}
              order by 1, 2, 3 limit ${limit}`,
          ids.length,
        )
      },
      taggedItems: (userId, paths, limit) =>
        paths.length === 0
          ? Effect.succeed([])
          : rows<{ entity_id: string; path: string }>(sql`
              select et.entity_id, tg.path from entity_tags et
              join tags tg on tg.id = et.tag_id
              join entities e on e.id = et.entity_id
              where tg.path = any(${sql.param([...paths])}::text[])
                and ${visibleTo(userId, sql`e.id`)}
              order by e.updated_at desc, e.id desc limit ${limit}`).pipe(
              Effect.map((found) =>
                found.map((row) => ({ itemId: row.entity_id as EntityId, path: row.path })),
              ),
            ),
      file: (userId, fileId) =>
        rows<{
          id: string
          name: string
          mime: string
          size: number
          parent_id: string | null
        }>(sql`
          select f.id, f.name, f.mime, f.size, e.parent_id
          from files f join entities e on e.id = f.id
          where f.id = ${fileId}::uuid and ${visibleTo(userId, sql`f.id`)}`).pipe(
          Effect.map(([row]) =>
            row === undefined
              ? undefined
              : {
                  id: row.id as EntityId,
                  name: row.name,
                  type: row.mime,
                  size: Number(row.size),
                  itemId: row.parent_id as EntityId | null,
                },
          ),
        ),
      saveDelegation: (componentId, userId, purpose) =>
        db
          .insert(componentDelegations)
          .values({ componentId, userId, purpose })
          .returning({ id: componentDelegations.id })
          .pipe(
            Effect.map(([row]) => row!.id),
            Effect.orDie,
          ),
      findDelegation: (id) =>
        db
          .select()
          .from(componentDelegations)
          .where(eq(componentDelegations.id, id))
          .pipe(
            Effect.map(([row]) =>
              row === undefined
                ? undefined
                : {
                    ...row,
                    componentId: row.componentId as ComponentId,
                    userId: row.userId as UserId,
                  },
            ),
            Effect.orDie,
          ),
      revokeDelegation: (id, at) =>
        db
          .update(componentDelegations)
          .set({ revokedAt: at })
          .where(eq(componentDelegations.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      listDelegations: (userId) =>
        db
          .select()
          .from(componentDelegations)
          .where(userId === null ? undefined : eq(componentDelegations.userId, userId))
          .orderBy(desc(componentDelegations.createdAt))
          .pipe(
            Effect.map((found) =>
              found.map((row) => ({
                ...row,
                componentId: row.componentId as ComponentId,
                userId: row.userId as UserId,
              })),
            ),
            Effect.orDie,
          ),
      listComponentDelegations: (componentId) =>
        db
          .select()
          .from(componentDelegations)
          .where(eq(componentDelegations.componentId, componentId))
          .orderBy(desc(componentDelegations.createdAt))
          .pipe(
            Effect.map((found) =>
              found.map((row) => ({
                ...row,
                componentId: row.componentId as ComponentId,
                userId: row.userId as UserId,
              })),
            ),
            Effect.orDie,
          ),
      personalRows: (componentId, tables, userId) =>
        Effect.gen(function* () {
          const found: Record<string, ReadonlyArray<Record<string, unknown>>> = {}
          for (const { table, column } of yield* existingTables(componentId, tables)) {
            // As JSON from Postgres: timestamps, bigints and numerics become values an export
            // can hold.
            const selected = yield* rows<{ row: Record<string, unknown> }>(
              sql`select to_jsonb(t) as row from ${tableOf(componentId, table)} t
                  where t.${sql.identifier(column)}::text = ${userId}`,
            )
            found[table] = selected.map((item) => item.row)
          }
          return found
        }),
      erasePersonalRows: (componentId, tables, userId) =>
        Effect.gen(function* () {
          let erased = 0
          for (const { table, column } of yield* existingTables(componentId, tables)) {
            const [counted] = yield* rows<{ n: number }>(
              sql`with gone as (
                    delete from ${tableOf(componentId, table)}
                    where ${sql.identifier(column)}::text = ${userId} returning 1)
                  select count(*)::int as n from gone`,
            )
            erased += counted?.n ?? 0
          }
          return erased
        }),
    })
  }),
)
