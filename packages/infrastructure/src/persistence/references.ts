/**
 * Cross-references (`references`) and the entity reads behind mention and link resolution. Where a
 * target opens and what a written name points at are its type's resolver's (`items.ts`).
 */
import { ReferenceStore } from "@audit/application/references"
import { entities, entityTypes, references } from "@audit/db/schema"
import { actorUserId } from "@audit/domain/actor"
import type { EntityType, ReferenceKind } from "@audit/domain/entity"
import type { EntityId } from "@audit/domain/ids"
import { and, eq, inArray, isNull, type SQL, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { visibleTo } from "./access.ts"
import { projectSlugFor, visibilityCondition } from "./authz.ts"

interface BacklinkRow {
  readonly source_id: string
  readonly source_type: EntityType
  readonly source_title: string
  readonly kind: ReferenceKind
  readonly snippet: string | null
  readonly updated_at: Date | string
  readonly project_slug: string | null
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
            key: references.targetKey,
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
            key: references.targetKey,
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

      filterLinkTargets: (viewer, ids) =>
        entityIdsWhere(
          ids,
          and(
            visibilityCondition(viewer, sql`${entities.id}`),
            sql`${entities.type} in (select ${entityTypes.type} from ${entityTypes} where ${entityTypes.linkable})`,
          ),
        ),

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

      readableKeys: (viewer, keys) =>
        keys.length === 0
          ? Effect.succeed([])
          : db
              .selectDistinct({ key: references.targetKey })
              .from(references)
              .innerJoin(entities, eq(entities.id, references.sourceId))
              .where(
                and(
                  inArray(references.targetKey, [...keys]),
                  isNull(entities.deletedAt),
                  visibilityCondition(viewer, sql`${entities.id}`),
                ),
              )
              .pipe(
                Effect.map((rows) => rows.flatMap((row) => (row.key === null ? [] : [row.key]))),
                Effect.orDie,
              ),

      // A message's channel and author, a comment's task or doc: the parent of a visible source
      // is visible, as sources inherit their parent's access.
      listBacklinkSources: (viewer, target) =>
        db
          .execute<BacklinkRow>(
            sql`select r.source_id, e.type as source_type, e.title as source_title, r.kind,
                r.snippet, e.updated_at,
                ${projectSlugFor(viewer, sql`coalesce(sp.id, pp.id)`, sql`coalesce(sp.slug, pp.slug)`)} as project_slug,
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
              where ${"targetId" in target ? sql`r.target_id = ${target.targetId}` : sql`r.target_key = ${target.targetKey}`}
                and e.deleted_at is null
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
                projectSlug: row.project_slug,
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
