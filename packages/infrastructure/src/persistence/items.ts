/**
 * The item type registries over Postgres (`entity_types`, `notification_kinds`) and core's item
 * resolver: where a person, team, project, board, task, doc, channel, message or file opens and
 * which of them a written `[[name]]` names. Built-in features' and components' types register their
 * own resolvers in the same registry.
 */
import {
  type ItemResolver,
  type ItemRoute,
  ItemTypeConflict,
  itemResolversLayer,
  ItemTypeStore,
  type NamedItem,
} from "@audit/application/items"
import { entityTypes, notificationKinds } from "@audit/db/schema"
import type { EntityType } from "@audit/domain/entity"
import type { EntityId } from "@audit/domain/ids"
import { eq, type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db, type Database } from "../database.ts"
import { projectSlugFor } from "./authz.ts"
import { hasSqlState } from "./errors.ts"

/** An `in (…)` list of text values. */
const textList = (values: ReadonlyArray<string>): SQL =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )

interface CoreRouteRow {
  readonly id: string
  readonly type: EntityType
  readonly project_slug: string | null
  /** For a project: the project's own slug. */
  readonly own_slug: string | null
  readonly number: number | null
  readonly channel_id: string | null
  /** A message's channel's name, kind and author's name. */
  readonly channel_name: string | null
  readonly channel_kind: string | null
  readonly author_name: string | null
}

/**
 * A message has no title of its own: it is `#channel · author`, the author alone in a direct
 * message.
 */
const messageTitle = (row: CoreRouteRow): string => {
  const author = row.author_name ?? ""
  const direct = row.channel_kind === "dm" || row.channel_kind === "group_dm"
  return direct || !row.channel_name
    ? author
    : `#${row.channel_name}${author === "" ? "" : ` · ${author}`}`
}

/**
 * The paths the web's entity links use: a task by its project's slug and number (by its id when
 * the reader may not see the project), a doc under its project (space docs under `/docs`), a
 * project's page, a board on its project, a channel, a message in its
 * channel, a person the conversation with them, a team its page (the project settings for a
 * project's own team), a folder its project's or the space's docs revealing it, and a file its
 * preview (`/files/<id>`, served outside the app). Comments and spaces have no page of their own.
 */
const coreHref = (row: CoreRouteRow): string | null => {
  const slug = row.project_slug
  switch (row.type) {
    case "task":
      return row.number === null
        ? null
        : slug === null
          ? `/t/${row.id}`
          : `/p/${slug}/t/${row.number}`
    case "doc":
      return slug === null ? `/docs/${row.id}` : `/p/${slug}/docs/${row.id}`
    case "folder":
      return slug === null ? `/docs?folder=${row.id}` : `/p/${slug}/docs?folder=${row.id}`
    case "project":
      return row.own_slug === null ? null : `/p/${row.own_slug}`
    case "board":
      return slug === null ? null : `/p/${slug}/board`
    case "channel":
      return `/c/${row.id}`
    case "message":
      return row.channel_id === null ? null : `/c/${row.channel_id}`
    case "user":
      return `/dm/${row.id}`
    case "team":
      return slug === null ? `/admin/teams?team=${row.id}` : `/p/${slug}/settings`
    case "file":
      return `/files/${row.id}`
    default:
      return null
  }
}

const coreTypes: ReadonlyArray<EntityType> = [
  "user",
  "team",
  "project",
  "board",
  "task",
  "doc",
  "comment",
  "channel",
  "message",
  "file",
  "space",
  "folder",
]

/** Core's resolver: one query for every core type in a batch, as the joins it replaces were. */
const coreItemResolver = (db: Database): ItemResolver => ({
  types: coreTypes,
  routes: (ids, viewer) =>
    db
      .execute<CoreRouteRow>(
        sql`select m.id, m.type,
            ${projectSlugFor(viewer, sql`coalesce(p.id, own.id)`, sql`coalesce(p.slug, own.slug)`)} as project_slug,
            ${projectSlugFor(viewer, sql`own.id`, sql`own.slug`)} as own_slug,
            t.number, ms.channel_id, ch.name as channel_name, ch.kind as channel_kind,
            author.display_name as author_name
          from entities m
          left join projects p on p.id = m.project_id
          left join projects own on own.id = m.id
          left join tasks t on t.id = m.id
          left join messages ms on ms.id = m.id
          left join channels ch on ch.id = ms.channel_id
          left join user_profiles author on author.user_id = ms.author_id
          where m.id = any(${sql.param([...ids])}::uuid[])`,
      )
      .pipe(
        Effect.map((result) =>
          result.rows.map((row): ItemRoute => ({
            id: row.id as EntityId,
            href: coreHref(row),
            title: row.type === "message" ? messageTitle(row) : null,
            projectSlug: row.project_slug,
            number: row.number,
            channelId: row.channel_id as EntityId | null,
            startsAt: null,
          })),
        ),
        Effect.orDie,
      ),
  named: (type, names) => {
    const lower = textList(names)
    // Tasks are named by their ref, through `ProjectReads.findVisibleRefs`.
    const query =
      type === "user"
        ? sql`select e.id, e.title as name, e.title
            from entities e
            join workspace_members wm on wm.user_id = e.id
            join user_profiles up on up.user_id = e.id
            where e.type = 'user' and lower(e.title) in (${lower})
              and up.deactivated_at is null and e.deleted_at is null`
        : type === "channel"
          ? sql`select e.id, e.title as name, e.title
            from entities e
            join channels ch on ch.id = e.id
            where ch.kind not in ('dm', 'group_dm') and lower(e.title) in (${lower})
              and e.deleted_at is null`
          : null
    if (query === null) return Effect.succeed([])
    return db.execute<{ id: string; name: string; title: string }>(query).pipe(
      Effect.map((result) =>
        result.rows.map((row): NamedItem => ({ ...row, id: row.id as EntityId })),
      ),
      Effect.orDie,
    )
  },
})

/** The resolvers every instance starts with: core's. */
export const ItemResolversLive = itemResolversLayer(
  Effect.gen(function* () {
    const db = yield* Db
    return [coreItemResolver(db)]
  }),
)

export const ItemTypeStoreLive = Layer.effect(
  ItemTypeStore,
  Effect.gen(function* () {
    const db = yield* Db
    return ItemTypeStore.of({
      // One row per statement, so a refused change names its type.
      registerEntityTypes: (componentId, rows) =>
        Effect.forEach(
          rows,
          (row) =>
            db
              .insert(entityTypes)
              .values({ ...row, componentId })
              .onConflictDoUpdate({
                target: entityTypes.type,
                set: {
                  container: row.container,
                  linkable: row.linkable,
                  searchable: row.searchable,
                },
                setWhere: eq(entityTypes.componentId, componentId),
              })
              .pipe(
                Effect.catch((error) =>
                  hasSqlState(error, ["23514"])
                    ? Effect.fail(
                        new ItemTypeConflict({
                          type: row.type,
                          message: `${row.type} holds entities: whether it is a container cannot change`,
                        }),
                      )
                    : Effect.die(error),
                ),
              ),
          { discard: true },
        ),
      registerNotificationKinds: (componentId, kinds) =>
        db
          .insert(notificationKinds)
          .values(kinds.map((kind) => ({ kind: kind as never, componentId })))
          .onConflictDoNothing()
          .pipe(Effect.asVoid, Effect.orDie),
      findActiveNotificationKind: (kind) =>
        db
          .execute<{ component_id: string | null }>(
            sql`select nk.component_id from notification_kinds nk
              left join components c on c.id = nk.component_id
              where nk.kind = ${kind} and (c.id is null or c.status = 'enabled'
                or not (starts_with(nk.kind, c.id || ':') or c.source = 'bundled'))`,
          )
          .pipe(
            Effect.map((result) => {
              const row = result.rows[0]
              return row === undefined ? undefined : { componentId: row.component_id }
            }),
            Effect.orDie,
          ),
      visibleTypes: () =>
        db
          .execute<{
            type: string
            component_id: string | null
            container: boolean
            linkable: boolean
            searchable: boolean
          }>(
            sql`select type, component_id, container, linkable, searchable from entity_types
              where not (type = any(audit_hidden_entity_types()))
              order by type`,
          )
          .pipe(
            Effect.map((result) =>
              result.rows.map((row) => ({
                type: row.type as EntityType,
                componentId: row.component_id,
                container: row.container,
                linkable: row.linkable,
                searchable: row.searchable,
              })),
            ),
            Effect.orDie,
          ),
    })
  }),
)
