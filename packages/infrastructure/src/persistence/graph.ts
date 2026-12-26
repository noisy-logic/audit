/**
 * Graph and unlinked-mention reads over `entities`, `references`, `entity_tags` and `docs`.
 * Every entity read is filtered with `visibilityCondition` in the query itself.
 */
import { GraphReads, type GraphEntityRow } from "@audit/application/graph/ports"
import type { Actor } from "@audit/domain/actor"
import type { EntityType, ReferenceKind } from "@audit/domain/entity"
import type { EntityId } from "@audit/domain/ids"
import { type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { projectSlugFor, visibilityCondition } from "./authz.ts"

/** Ids per statement; keeps every statement well under Postgres' bind-parameter limit. */
const CHUNK = 10_000

const chunks = <A>(items: ReadonlyArray<A>): ReadonlyArray<ReadonlyArray<A>> => {
  const out: A[][] = []
  for (let start = 0; start < items.length; start += CHUNK) {
    out.push(items.slice(start, start + CHUNK))
  }
  return out
}

/** `(values ($1::uuid), …)`: a set of ids to join or test membership against. */
const idValues = (ids: ReadonlyArray<string>) =>
  sql`(values ${sql.join(
    ids.map((id) => sql`(${id}::uuid)`),
    sql`, `,
  )})`

const likeEscape = (text: string) => text.replace(/[\\%_]/g, "\\$&")

interface EntityRow {
  readonly id: string
  readonly type: EntityType
  readonly title: string
  readonly project_slug: string | null
  readonly number: number | null
}

const entityJoins = sql`
  left join projects p on p.id = coalesce(e.project_id, case when e.type = 'project' then e.id end)
  left join tasks t on t.id = e.id`

const toEntity = (row: EntityRow): GraphEntityRow => ({
  id: row.id as EntityId,
  type: row.type,
  title: row.title,
  projectSlug: row.project_slug,
  number: row.number,
})

/** Runs `read` over `ids` a chunk at a time and concatenates the rows. */
const perChunk = <A>(
  ids: ReadonlyArray<EntityId>,
  read: (chunk: ReadonlyArray<EntityId>) => Effect.Effect<ReadonlyArray<A>>,
) => Effect.forEach(chunks(ids), read).pipe(Effect.map((parts) => parts.flat()))

export const GraphReadsLive = Layer.effect(
  GraphReads,
  Effect.gen(function* () {
    const db = yield* Db

    /** `GraphEntityRow`s of the entities under alias `e`, as `viewer` may read them. */
    const entities = (viewer: Actor, where: SQL, tail: SQL = sql``) =>
      db
        .execute<EntityRow>(
          sql`select e.id, e.type, e.title,
              ${projectSlugFor(viewer, sql`p.id`, sql`p.slug`)} as project_slug, t.number
            from entities e ${entityJoins} where ${where} ${tail}`,
        )
        .pipe(
          Effect.map((result) => result.rows.map(toEntity)),
          Effect.orDie,
        )

    return GraphReads.of({
      listEntities: (viewer, ids) =>
        perChunk(ids, (chunk) =>
          entities(
            viewer,
            sql`e.id in (select column1 from ${idValues(chunk)} v) and e.deleted_at is null
              and ${visibilityCondition(viewer, sql`e.id`)}`,
          ),
        ),

      listScope: (viewer, scope, limit) => {
        const conditions: SQL[] = [
          sql`e.deleted_at is null`,
          sql`e.type in (${sql.join(
            scope.types.map((type) => sql`${type}`),
            sql`, `,
          )})`,
        ]
        if (scope.projectId !== null) conditions.push(sql`e.project_id = ${scope.projectId}`)
        if (scope.folder !== null) {
          conditions.push(sql`e.id in (
            with recursive subtree(id) as (
              select f.id from entities f where f.id = ${scope.folder} and f.type = 'folder'
              union all
              select c.id from entities c join subtree s on c.parent_id = s.id
              where c.type in ('folder', 'doc')
            ) select id from subtree)`)
        }
        if (scope.tag !== null) {
          conditions.push(sql`exists (
            select 1 from entity_tags et join tags tg on tg.id = et.tag_id
            where et.entity_id = e.id
              and (tg.path = ${scope.tag} or tg.path like ${`${likeEscape(scope.tag)}/%`}))`)
        }
        if (scope.from !== null) conditions.push(sql`e.updated_at >= ${scope.from}`)
        if (scope.until !== null) conditions.push(sql`e.updated_at < ${scope.until}`)
        conditions.push(visibilityCondition(viewer, sql`e.id`))
        return entities(
          viewer,
          sql.join(conditions, sql` and `),
          sql`order by e.updated_at desc, e.id limit ${limit}`,
        )
      },

      listEdges: (ids) =>
        perChunk(ids, (chunk) =>
          db
            .execute<{ source_id: string; target_id: string; kind: ReferenceKind }>(sql`
              with ids(id) as ${idValues(chunk)}
              select r.source_id, r.target_id, r.kind from "references" r
              join entities s on s.id = r.source_id and s.deleted_at is null
              join entities t on t.id = r.target_id and t.deleted_at is null
              where r.source_id in (select id from ids)
              union
              select r.source_id, r.target_id, r.kind from "references" r
              join entities s on s.id = r.source_id and s.deleted_at is null
              join entities t on t.id = r.target_id and t.deleted_at is null
              where r.target_id in (select id from ids)`)
            .pipe(
              Effect.map((result) =>
                result.rows.map((row) => ({
                  sourceId: row.source_id as EntityId,
                  targetId: row.target_id as EntityId,
                  kind: row.kind,
                })),
              ),
              Effect.orDie,
            ),
        ),

      listTagsOf: (ids) =>
        perChunk(ids, (chunk) =>
          db
            .execute<{ entity_id: string; path: string }>(sql`
              select et.entity_id, tg.path from entity_tags et
              join tags tg on tg.id = et.tag_id
              where et.entity_id in (select column1 from ${idValues(chunk)} v)`)
            .pipe(
              Effect.map((result) =>
                result.rows.map((row) => ({ entityId: row.entity_id as EntityId, path: row.path })),
              ),
              Effect.orDie,
            ),
        ),

      listTagged: (viewer, paths, limit) =>
        paths.length === 0
          ? Effect.succeed([])
          : db
              .execute<{ entity_id: string; path: string }>(sql`
              select et.entity_id, tg.path from entity_tags et
              join tags tg on tg.id = et.tag_id
              join entities e on e.id = et.entity_id
              where tg.path in (${sql.join(
                paths.map((path) => sql`${path}`),
                sql`, `,
              )})
                and e.deleted_at is null and ${visibilityCondition(viewer, sql`e.id`)}
              order by e.updated_at desc, e.id
              limit ${limit}`)
              .pipe(
                Effect.map((result) =>
                  result.rows.map((row) => ({
                    entityId: row.entity_id as EntityId,
                    path: row.path,
                  })),
                ),
                Effect.orDie,
              ),
    })
  }),
)
