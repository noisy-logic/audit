/**
 * Cross-references (`references`) and the entity reads behind mention and link resolution.
 */
import { type NamedTargetType, ReferenceStore } from "@audit/application/references"
import { entities, events, messages, projects, references, tasks } from "@audit/db/schema"
import { actorUserId } from "@audit/domain/actor"
import type { EntityType, ReferenceKind } from "@audit/domain/entity"
import type { EntityId } from "@audit/domain/ids"
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { visibleTo } from "./access.ts"
import { visibilityCondition } from "./authz.ts"

interface BacklinkRow {
  readonly source_id: string
  readonly source_type: EntityType
  readonly source_title: string
  readonly kind: ReferenceKind
  readonly snippet: string | null
  readonly updated_at: Date | string
  readonly project_key: string | null
  readonly number: number | null
  readonly channel_id: string | null
  readonly channel_name: string | null
  readonly channel_kind: string | null
  readonly author_name: string | null
  readonly parent_id: string | null
  readonly parent_type: EntityType | null
  readonly parent_title: string | null
}

export const ReferenceStoreLive = Layer.effect(
  ReferenceStore,
  Effect.gen(function* () {
    const db = yield* Db

    const entityIdsWhere = (ids: ReadonlyArray<EntityId>, condition: SQL | undefined) =>
      db
        .select({ id: entities.id })
        .from(entities)
        .where(and(inArray(entities.id, ids), condition))
        .pipe(
          Effect.map((rows) => rows.map((row) => row.id as EntityId)),
          Effect.orDie,
        )

    return ReferenceStore.of({
      listTargets: (sourceId, kind) =>
        db
          .select({
            id: references.id,
            targetId: references.targetId,
            anchor: references.targetAnchor,
            title: references.targetTitle,
            snippet: references.snippet,
          })
          .from(references)
          .where(and(eq(references.sourceId, sourceId), eq(references.kind, kind)))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({ ...row, targetId: row.targetId as EntityId | null })),
            ),
            Effect.orDie,
          ),

      listTargetsOfKinds: (sourceId, kinds) =>
        db
          .select({
            id: references.id,
            kind: references.kind,
            targetId: references.targetId,
            anchor: references.targetAnchor,
            title: references.targetTitle,
            snippet: references.snippet,
          })
          .from(references)
          .where(and(eq(references.sourceId, sourceId), inArray(references.kind, [...kinds])))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                ...row,
                kind: row.kind as ReferenceKind,
                targetId: row.targetId as EntityId | null,
              })),
            ),
            Effect.orDie,
          ),

      filterVisible: (viewer, ids) =>
        entityIdsWhere(ids, visibilityCondition(viewer, sql`${entities.id}`)),

      filterFormerlyVisible: (viewer, ids) => {
        const userId = actorUserId(viewer)
        return entityIdsWhere(
          ids,
          userId === null
            ? sql`true`
            : visibleTo(userId, sql`${entities.id}`, { includeDeleted: true }),
        )
      },

      deleteRows: (ids) =>
        db
          .delete(references)
          .where(inArray(references.id, [...ids]))
          .pipe(Effect.asVoid, Effect.orDie),

      insert: (rows) =>
        db
          .insert(references)
          .values([...rows])
          .pipe(Effect.asVoid, Effect.orDie),

      updateSnippet: (id, snippet) =>
        db
          .update(references)
          .set({ snippet })
          .where(eq(references.id, id))
          .pipe(Effect.asVoid, Effect.orDie),

      findEntities: (ids) =>
        db
          .select({
            id: entities.id,
            type: entities.type,
            title: entities.title,
            deletedAt: entities.deletedAt,
          })
          .from(entities)
          .where(inArray(entities.id, ids))
          .pipe(
            Effect.map((rows) => rows.map((row) => ({ ...row, id: row.id as EntityId }))),
            Effect.orDie,
          ),

      findRoutes: (ids) =>
        db
          .select({
            id: entities.id,
            projectKey: projects.key,
            number: tasks.number,
            channelId: messages.channelId,
            startsAt: events.startsAt,
          })
          .from(entities)
          .leftJoin(
            projects,
            eq(
              projects.id,
              sql`coalesce(${entities.projectId}, case when ${entities.type} = 'project' then ${entities.id} end)`,
            ),
          )
          .leftJoin(tasks, eq(tasks.id, entities.id))
          .leftJoin(messages, eq(messages.id, entities.id))
          .leftJoin(events, eq(events.id, entities.id))
          .where(inArray(entities.id, ids))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                ...row,
                id: row.id as EntityId,
                channelId: row.channelId as EntityId | null,
              })),
            ),
            Effect.orDie,
          ),

      // A message's channel and author, a comment's task or doc: the parent of a visible source
      // is visible, as sources inherit their parent's access.
      listBacklinkSources: (viewer, targetId) =>
        db
          .execute<BacklinkRow>(
            sql`select r.source_id, e.type as source_type, e.title as source_title, r.kind,
                r.snippet, e.updated_at, coalesce(sp.key, pp.key) as project_key,
                coalesce(st.number, pt.number) as number, ms.channel_id, ch.name as channel_name,
                ch.kind as channel_kind, author.display_name as author_name,
                cm.target_id as parent_id, pe.type as parent_type, pe.title as parent_title
              from "references" r
              join entities e on e.id = r.source_id
              left join projects sp on sp.id = e.project_id
              left join tasks st on st.id = e.id
              left join messages ms on ms.id = e.id
              left join channels ch on ch.id = ms.channel_id
              left join comments cm on cm.id = e.id
              left join entities pe on pe.id = cm.target_id
              left join tasks pt on pt.id = cm.target_id
              left join projects pp on pp.id = pe.project_id
              left join user_profiles author on author.user_id = coalesce(ms.author_id, cm.author_id)
              where r.target_id = ${targetId} and e.deleted_at is null
                and ${visibilityCondition(viewer, sql`e.id`)}
              order by e.updated_at desc`,
          )
          .pipe(
            Effect.map((result) =>
              result.rows.map((row) => ({
                sourceId: row.source_id as EntityId,
                sourceType: row.source_type,
                sourceTitle: row.source_title,
                kind: row.kind,
                snippet: row.snippet,
                updatedAt: new Date(row.updated_at),
                projectKey: row.project_key,
                number: row.number,
                channelId: row.channel_id as EntityId | null,
                channelName:
                  row.channel_kind === "dm" || row.channel_kind === "group_dm"
                    ? null
                    : row.channel_name,
                authorName: row.author_name,
                parentId: row.parent_id as EntityId | null,
                parentType: row.parent_type,
                parentTitle: row.parent_title,
              })),
            ),
            Effect.orDie,
          ),

      listNamedTargets: (viewer, names) => {
        const of = (type: NamedTargetType) => [
          ...new Set(
            names.filter((item) => item.type === type).map((item) => item.name.toLowerCase()),
          ),
        ]
        const inList = (values: ReadonlyArray<string>) =>
          sql.join(
            values.map((value) => sql`${value}`),
            sql`, `,
          )
        const visible = visibilityCondition(viewer, sql`e.id`)
        const parts: SQL[] = []
        const taskKeys = of("task")
        if (taskKeys.length > 0) {
          parts.push(sql`select e.id, 'task' as type, p.key || '-' || t.number as name, e.title
            from tasks t
            join entities e on e.id = t.id
            join projects p on p.id = t.project_id
            where lower(p.key || '-' || t.number) in (${inList(taskKeys)})
              and e.deleted_at is null and ${visible}`)
        }
        const people = of("user")
        if (people.length > 0) {
          parts.push(sql`select e.id, 'user' as type, e.title as name, e.title
            from entities e
            join workspace_members wm on wm.user_id = e.id
            join user_profiles up on up.user_id = e.id
            where e.type = 'user' and lower(e.title) in (${inList(people)})
              and up.deactivated_at is null and e.deleted_at is null and ${visible}`)
        }
        const channelNames = of("channel")
        if (channelNames.length > 0) {
          parts.push(sql`select e.id, 'channel' as type, e.title as name, e.title
            from entities e
            join channels ch on ch.id = e.id
            where ch.kind not in ('dm', 'group_dm') and lower(e.title) in (${inList(channelNames)})
              and e.deleted_at is null and ${visible}`)
        }
        const eventNames = of("event")
        if (eventNames.length > 0) {
          parts.push(sql`select e.id, 'event' as type, e.title as name, e.title
            from entities e
            join events ev on ev.id = e.id
            where ev.recurrence_parent_id is null and lower(e.title) in (${inList(eventNames)})
              and e.deleted_at is null and ${visible}`)
        }
        if (parts.length === 0) return Effect.succeed([])
        return db
          .execute<{ id: string; type: NamedTargetType; name: string; title: string }>(
            sql.join(parts, sql` union all `),
          )
          .pipe(
            Effect.map((result) => result.rows.map((row) => ({ ...row, id: row.id as EntityId }))),
            Effect.orDie,
          )
      },

      listUnresolvedSources: (viewer, title) =>
        db
          .selectDistinct({ sourceId: references.sourceId })
          .from(references)
          .innerJoin(entities, eq(entities.id, references.sourceId))
          .where(
            and(
              isNull(references.targetId),
              inArray(references.kind, ["wikilink", "embed"]),
              sql`lower(${references.targetTitle}) = ${title.toLowerCase()}`,
              eq(entities.type, "doc"),
              isNull(entities.deletedAt),
              visibilityCondition(viewer, sql`${entities.id}`),
            ),
          )
          .pipe(
            Effect.map((rows) => rows.map((row) => row.sourceId as EntityId)),
            Effect.orDie,
          ),
    })
  }),
)
