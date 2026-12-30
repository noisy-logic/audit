/**
 * Search over Postgres. Visibility is a WHERE condition so restricted items, deleted items and
 * private channel messages never reach ranking, snippets or counts. Snippets are built by
 * `ts_headline` on the limited hit set only.
 */
import {
  type IndexSource,
  SearchReads,
  type SearchFilter,
  type SearchHitRow,
  type SearchKeyset,
  type SearchMatch,
  SearchStore,
  SNIPPET_MARK_END,
  SNIPPET_MARK_START,
} from "@audit/application/search/ports"
import {
  channels,
  comments,
  derivedUpgrades,
  docs,
  entities,
  messages,
  projects,
  recentItems,
  tasks,
  trailEvents,
} from "@audit/db/schema"
import type { EntityType } from "@audit/domain/entity"
import type { EntityId } from "@audit/domain/ids"
import { and, asc, desc, eq, gt, isNull, type SQL, sql } from "drizzle-orm"
import type { PgColumn } from "drizzle-orm/pg-core"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { projectSlugFor, visibilityCondition } from "./authz.ts"
import { folderTitles } from "./docs.ts"
import { carriesTags } from "./tags.ts"

const MARKS = `StartSel=${SNIPPET_MARK_START}, StopSel=${SNIPPET_MARK_END}`
const HEADLINE = `${MARKS}, MaxFragments=1, MaxWords=24, MinWords=5`
/** A short text is quoted whole: a fragment ends on a word and drops what follows it (`)`, `!`). */
const WHOLE = `${MARKS}, HighlightAll=true`
const WHOLE_CHARS = 200

/** `text` with the words of `q` marked: whole when short, else the fragment around them. */
const headline = (text: SQL, q: string) =>
  sql`ts_headline(audit_search_config(), ${text}, plainto_tsquery(audit_search_config(), ${q}),
    case when char_length(${text}) <= ${WHOLE_CHARS} then ${WHOLE} else ${HEADLINE} end)`

interface HitRow {
  readonly id: string
  readonly type: EntityType
  readonly title: string
  readonly project_id: string | null
  readonly updated_at: Date
  readonly snippet: string | null
}

const toHitRow = (row: HitRow): SearchHitRow => ({
  id: row.id,
  type: row.type,
  title: row.title,
  projectId: row.project_id,
  updatedAt: row.updated_at,
  snippet: row.snippet,
})

/** Escapes LIKE wildcards so the user's text matches literally. */
export const likeEscape = (text: string) => text.replace(/[\\%_]/g, "\\$&")

/**
 * Hit columns over an alias `m`; `snippet` is raw (unescaped) text. Where a hit opens is its
 * type's resolver's (`itemRoutes`), so no hit query joins a feature's tables.
 */
const hitColumns = (snippet: SQL) =>
  sql`m.id, m.type, m.title, m.project_id, m.updated_at, ${snippet} as snippet`

/** Types search finds (`entity_types.searchable`), read once per statement. */
const searchableTypes = sql`array(select st.type from entity_types st where st.searchable)`

interface SwitchRow {
  readonly doc_id: string
  readonly title: string
  readonly icon: string | null
  readonly project_id: string | null
  readonly project_slug: string | null
  readonly match: "title" | "alias" | "heading"
  readonly text: string
  readonly folder_path: ReadonlyArray<string | null>
  readonly updated_at: Date | string
}

interface WindowRow {
  readonly id: string
  readonly type: EntityType
  readonly title: string
  readonly project_id: string | null
  readonly updated_at: Date
  readonly rank_text: string
  readonly updated_text: string
  readonly visible_flag: number
}

interface MatchSpec {
  readonly match: SQL
  readonly rank: SQL
}

const matchSpec = (match: SearchMatch, q: string): MatchSpec => {
  switch (match) {
    case "all":
      return { match: sql`true`, rank: sql`0` }
    case "fts":
      return { match: sql`qq.tsq @@ e.search`, rank: sql`ts_rank_cd(e.search, qq.tsq)` }
    case "trgm":
      return { match: sql`e.title % ${q}`, rank: sql`similarity(e.title, ${q})` }
  }
}

/** Strictly after `keyset` in the order rank desc, updated_at desc, id asc. */
const afterKeyset = (rank: SQL, keyset: SearchKeyset | null): SQL =>
  keyset === null
    ? sql`true`
    : sql`((${rank}) < ${keyset.rank}::real
        or ((${rank}) = ${keyset.rank}::real and (
          e.updated_at < ${keyset.updated}::timestamptz
          or (e.updated_at = ${keyset.updated}::timestamptz and e.id > ${keyset.id}))))`

/** The filter as conditions on `entities e`; visibility is not included. */
const filterConditions = (filter: SearchFilter): SQL[] => {
  const conditions: SQL[] = [sql`e.deleted_at is null`, sql`e.type = any(${searchableTypes})`]
  if (filter.types !== undefined && filter.types.length > 0)
    conditions.push(
      sql`e.type in (${sql.join(
        filter.types.map((t) => sql`${t}`),
        sql`, `,
      )})`,
    )
  if (filter.projectId !== undefined) conditions.push(sql`e.project_id = ${filter.projectId}`)
  if (filter.authorId !== undefined) conditions.push(sql`e.created_by = ${filter.authorId}`)
  if (filter.updatedFrom !== undefined) conditions.push(sql`e.updated_at >= ${filter.updatedFrom}`)
  if (filter.updatedTo !== undefined) conditions.push(sql`e.updated_at <= ${filter.updatedTo}`)
  if (filter.mentionsUserId !== undefined) {
    conditions.push(sql`exists (
        select 1 from "references" r
        where r.source_id = e.id and r.target_id = ${filter.mentionsUserId} and r.kind = 'mention')`)
  }
  if (filter.tags !== undefined && filter.tags.length > 0) {
    conditions.push(carriesTags(sql`e.id`, filter.tags))
  }
  return conditions
}

export const SearchStoreLive = Layer.effect(
  SearchStore,
  Effect.gen(function* () {
    const db = yield* Db
    return SearchStore.of({
      findVisibleEntity: (viewer, entityId) =>
        db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.id, entityId),
              isNull(entities.deletedAt),
              visibilityCondition(viewer, sql`${entities.id}`),
            ),
          )
          .pipe(
            Effect.map((rows) => rows[0]?.id as EntityId | undefined),
            Effect.orDie,
          ),
      upsertRecentItem: (userId, entityId) =>
        db
          .insert(recentItems)
          .values({ userId, entityId, viewedAt: new Date() })
          .onConflictDoUpdate({
            target: [recentItems.userId, recentItems.entityId],
            set: { viewedAt: sql`now()` },
          })
          .pipe(Effect.asVoid, Effect.orDie),
      listIndexSources: (kind, afterId, limit, projectId) => {
        const after = (id: PgColumn) =>
          and(
            afterId === null ? undefined : gt(id, afterId),
            projectId === undefined
              ? undefined
              : sql`${id} in (select id from ${entities} where ${entities.projectId} = ${projectId})`,
          )
        const page = (): Effect.Effect<ReadonlyArray<IndexSource>, unknown> => {
          switch (kind) {
            case "task":
              return db
                .select({
                  id: tasks.id,
                  number: tasks.number,
                  description: tasks.description,
                })
                .from(tasks)
                .where(after(tasks.id))
                .orderBy(asc(tasks.id))
                .limit(limit)
                .pipe(Effect.map((rows) => rows.map((row) => ({ kind, ...row }))))
            case "project":
              return db
                .select({ id: projects.id, slug: projects.slug, name: projects.name })
                .from(projects)
                .where(after(projects.id))
                .orderBy(asc(projects.id))
                .limit(limit)
                .pipe(Effect.map((rows) => rows.map((row) => ({ kind, ...row }))))
            case "channel":
              return db
                .select({ id: channels.id, name: channels.name, topic: channels.topic })
                .from(channels)
                .where(after(channels.id))
                .orderBy(asc(channels.id))
                .limit(limit)
                .pipe(Effect.map((rows) => rows.map((row) => ({ kind, ...row }))))
            case "message":
              return db
                .select({
                  id: messages.id,
                  bodyText: messages.bodyText,
                  body: sql<unknown>`case when ${messages.deletedAt} is null then ${messages.body} end`,
                })
                .from(messages)
                .where(after(messages.id))
                .orderBy(asc(messages.id))
                .limit(limit)
                .pipe(Effect.map((rows) => rows.map((row) => ({ kind, ...row }))))
            case "comment":
              return db
                .select({ id: comments.id, bodyText: comments.bodyText, body: comments.body })
                .from(comments)
                .where(after(comments.id))
                .orderBy(asc(comments.id))
                .limit(limit)
                .pipe(Effect.map((rows) => rows.map((row) => ({ kind, ...row }))))
            case "doc":
              return db
                .select({
                  id: docs.id,
                  content: docs.content,
                  deleted: sql<boolean>`exists (select 1 from ${entities} where ${entities.id} = ${docs.id} and ${entities.deletedAt} is not null)`,
                })
                .from(docs)
                .where(after(docs.id))
                .orderBy(asc(docs.id))
                .limit(limit)
                .pipe(Effect.map((rows) => rows.map((row) => ({ kind, ...row }))))
          }
        }
        return page().pipe(Effect.orDie)
      },
      listEntityIds: (type, afterId, limit, projectId) =>
        db
          .select({ id: entities.id })
          .from(entities)
          .where(
            and(
              eq(entities.type, type),
              afterId === null ? undefined : gt(entities.id, afterId),
              projectId === undefined ? undefined : eq(entities.projectId, projectId),
            ),
          )
          .orderBy(asc(entities.id))
          .limit(limit)
          .pipe(
            Effect.map((rows) => rows.map((row) => row.id as EntityId)),
            Effect.orDie,
          ),
      updateSearchText: (entityId, searchText) =>
        db
          .update(entities)
          .set({ searchText })
          .where(eq(entities.id, entityId))
          .pipe(Effect.asVoid, Effect.orDie),
      updateTitleAndText: (entityId, title, searchText) =>
        db
          .update(entities)
          .set({ title, searchText })
          .where(eq(entities.id, entityId))
          .pipe(Effect.asVoid, Effect.orDie),
      updateDocText: (docId, contentText) =>
        db
          .update(docs)
          .set({ contentText })
          .where(eq(docs.id, docId))
          .pipe(Effect.asVoid, Effect.orDie),
      hasDerivedUpgrade: (name) =>
        db
          .select({ name: derivedUpgrades.name })
          .from(derivedUpgrades)
          .where(eq(derivedUpgrades.name, name))
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.orDie,
          ),
      markDerivedUpgrade: (name) =>
        db
          .insert(derivedUpgrades)
          .values({ name })
          .onConflictDoNothing()
          .pipe(Effect.asVoid, Effect.orDie),
    })
  }),
)

export const SearchReadsLive = Layer.effect(
  SearchReads,
  Effect.gen(function* () {
    const db = yield* Db

    const hits = (query: SQL) =>
      db.execute<HitRow>(query).pipe(
        Effect.map((result) => result.rows.map(toHitRow)),
        Effect.orDie,
      )

    return SearchReads.of({
      listWindow: (viewer, request) => {
        const spec = matchSpec(request.match, request.q)
        const conditions = filterConditions(request.filter)
        return db
          .execute<WindowRow>(sql`
          with qq as materialized (
            select plainto_tsquery(audit_search_config(), ${request.q}) as tsq
          ),
          cand as (
            select e.id, e.type, e.title, e.project_id, e.updated_at, ${spec.rank} as rank
            from entities e
            cross join qq
            where ${sql.join([...conditions, spec.match, afterKeyset(spec.rank, request.after)], sql` and `)}
            order by rank desc, e.updated_at desc, e.id
            limit ${request.size}
          )
          select c.id, c.type, c.title, c.project_id, c.updated_at,
            c.rank::text as rank_text, c.updated_at::text as updated_text,
            case when ${visibilityCondition(viewer, sql`c.id`)} then 1 else 0 end as visible_flag
          from cand c
          order by c.rank desc, c.updated_at desc, c.id`)
          .pipe(
            Effect.map((result) =>
              result.rows.map((row) => ({
                id: row.id,
                rankText: row.rank_text,
                updatedText: row.updated_text,
                visible: row.visible_flag === 1,
              })),
            ),
            Effect.orDie,
          )
      },
      listHits: (ids, q) => {
        if (ids.length === 0) return Effect.succeed([])
        // The text the words were found in, once: the item's text, else its title.
        const snippet =
          q === ""
            ? sql`''`
            : sql`case
                when to_tsvector(audit_search_config(), m.search_text) @@ plainto_tsquery(audit_search_config(), ${q})
                then ${headline(sql`m.search_text`, q)}
                else ${headline(sql`m.title`, q)}
              end`
        return hits(sql`
            select ${hitColumns(snippet)}
            from entities m
            where m.id in (${sql.join(
              ids.map((id) => sql`${id}`),
              sql`, `,
            )})`)
      },
      listVisibleIds: (viewer, filter, ids) => {
        if (ids.length === 0) return Effect.succeed([])
        return db
          .execute<{ id: string }>(sql`
            select e.id from entities e
            where e.id in (${sql.join(
              ids.map((id) => sql`${id}`),
              sql`, `,
            )}) and ${sql.join([...filterConditions(filter), visibilityCondition(viewer, sql`e.id`)], sql` and `)}`)
          .pipe(
            Effect.map((result) => result.rows.map((row) => row.id)),
            Effect.orDie,
          )
      },
      listRecentHits: (viewer, userId, limit) =>
        hits(sql`
          select ${hitColumns(sql`''`)}
          from recent_items ri
          join entities m on m.id = ri.entity_id
          where ri.user_id = ${userId} and m.deleted_at is null and ${visibilityCondition(viewer, sql`m.id`)}
          order by ri.viewed_at desc
          limit ${limit}`),
      findTaskHit: (viewer, projectId, number) =>
        hits(sql`
        select ${hitColumns(sql`''`)}
        from tasks t
        join entities m on m.id = t.id
        where t.project_id = ${projectId} and t.number = ${number}
          and m.deleted_at is null and ${visibilityCondition(viewer, sql`m.id`)}`).pipe(
          Effect.map((rows) => rows[0]),
        ),
      listTaskNumberHits: (viewer, projectId, digits, limit) => {
        // Numbers starting with `digits` are ranges of the (project, number) index: 3, 30-39,
        // 300-399… up to nine digits.
        const ranges: Array<SQL> = []
        const start = Number(digits)
        const widths = digits === "" ? 0 : 10 - digits.length
        for (let more = 0, width = 1; more < widths; more++, width *= 10) {
          ranges.push(sql`t.number between ${start * width} and ${(start + 1) * width - 1}`)
        }
        return hits(sql`
        select ${hitColumns(sql`''`)}
        from tasks t
        join entities m on m.id = t.id
        where t.project_id = ${projectId}
          ${ranges.length === 0 ? sql`` : sql`and (${sql.join(ranges, sql` or `)})`}
          and m.deleted_at is null and ${visibilityCondition(viewer, sql`m.id`)}
        order by ${digits === "" ? sql`t.number desc` : sql`t.number <> ${Number(digits)}, t.number`}
        limit ${limit}`)
      },
      listTitleHits: (viewer, q, limit, within) => {
        const prefix = `${likeEscape(q)}%`
        const contains = `%${likeEscape(q)}%`
        const scope =
          within === null
            ? sql``
            : sql`and m.project_id = ${within.projectId} ${
                within.types === undefined
                  ? sql``
                  : sql`and m.type in (${sql.join(
                      within.types.map((type) => sql`${type}`),
                      sql`, `,
                    )})`
              }`
        return hits(sql`
        select ${hitColumns(sql`''`)}
        from entities m
        where m.deleted_at is null and m.type = any(${searchableTypes}) ${scope}
          and ${visibilityCondition(viewer, sql`m.id`)}
          and (m.title ilike ${contains} or m.title % ${q})
        order by (m.title ilike ${prefix}) desc, similarity(m.title, ${q}) desc, m.title
        limit ${limit}`)
      },
      listDocSwitchHits: (viewer, q, limit, tags, projectId) => {
        const prefix = `${likeEscape(q)}%`
        const contains = `%${likeEscape(q)}%`
        // The letters of the query in order, anything between them: "dlnt" finds "Daily notes".
        const fuzzy = `%${[...q.replace(/\s+/g, "")].map(likeEscape).join("%")}%`
        // Tags, and the project a query named first, keep only some docs.
        const tagged = sql`${tags.length === 0 ? sql`true` : carriesTags(sql`d.id`, tags)}
          and ${projectId === null ? sql`true` : sql`d.project_id = ${projectId}`}`
        // Without a query (a `tag:` search alone) every tagged doc matches by its title.
        const searching = q === "" ? sql`false` : sql`true`
        return db
          .execute<SwitchRow>(sql`
          with candidates as (
            select d.id, 'title' as match, e.title as text
            from docs d join entities e on e.id = d.id
            where e.deleted_at is null and (e.title ilike ${fuzzy} or e.title % ${q}) and ${tagged}
            union all
            select d.id, 'alias', a.alias
            from docs d join entities e on e.id = d.id
            cross join lateral unnest(d.aliases) as a(alias)
            where e.deleted_at is null and ${searching} and ${tagged}
              and (a.alias ilike ${fuzzy} or a.alias % ${q})
            union all
            select d.id, 'heading', h.text
            from docs d join entities e on e.id = d.id
            cross join lateral (
              select left((
                select string_agg(part #>> '{}', '')
                from jsonb_path_query(node, 'strict $.**.text') as part
              ), 300) as text
              from jsonb_path_query(d.content, 'strict $.** ? (@.type == "heading")') as node
            ) h
            where e.deleted_at is null and ${searching} and ${tagged}
              and d.content_text ilike ${contains} and h.text ilike ${contains}
          )
          select c.id as doc_id, e.title, d.icon, d.project_id,
            ${projectSlugFor(viewer, sql`p.id`, sql`p.slug`)} as project_slug,
            c.match, c.text, e.updated_at,
            ${folderTitles(viewer, sql`c.id`, sql`null`)} as folder_path
          from candidates c
          join docs d on d.id = c.id
          join entities e on e.id = c.id
          left join projects p on p.id = d.project_id
          where ${visibilityCondition(viewer, sql`c.id`)}
          order by
            (case when lower(c.text) = lower(${q}) then 4
              when c.text ilike ${prefix} then 3
              when c.text ilike ${contains} then 2
              else 1 end)
            + (case c.match when 'title' then 0.3 when 'alias' then 0.2 else 0 end)
            + similarity(c.text, ${q}) desc,
            e.updated_at desc, c.text, c.id
          limit ${limit}`)
          .pipe(
            Effect.map((result) =>
              result.rows.map((row) => ({
                docId: row.doc_id,
                title: row.title,
                icon: row.icon,
                projectId: row.project_id,
                projectSlug: row.project_slug,
                match: row.match,
                text: row.text,
                folderPath: row.folder_path,
                updatedAt: new Date(row.updated_at),
              })),
            ),
            Effect.orDie,
          )
      },
      findLatestTrailMark: (action) =>
        db
          .select({
            seq: trailEvents.seq,
            at: trailEvents.at,
            updated: sql<number | null>`(${trailEvents.meta}->'details'->>'updated')::int`,
          })
          .from(trailEvents)
          .where(eq(trailEvents.action, action))
          .orderBy(desc(trailEvents.seq))
          .limit(1)
          .pipe(
            Effect.map((rows) => rows[0]),
            Effect.orDie,
          ),
    })
  }),
)
