/**
 * The shared `entities` row: creation, row locks, version bumps and soft deletion.
 */
import { type EntityRow, EntityStore } from "@audit/application/entities"
import { entities } from "@audit/db/schema"
import { and, eq, isNull, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"

export const EntityStoreLive = Layer.effect(
  EntityStore,
  Effect.gen(function* () {
    const db = yield* Db
    return EntityStore.of({
      create: (entity) =>
        db
          .insert(entities)
          .values({
            id: entity.id,
            type: entity.type,
            title: entity.title,
            searchText: entity.searchText ?? "",
            parentId: entity.parentId ?? null,
            projectId: entity.projectId ?? null,
            restricted: entity.restricted ?? false,
            createdBy: entity.createdBy,
          })
          .pipe(Effect.asVoid, Effect.orDie),
      lock: (id, type) =>
        db
          .select({
            id: entities.id,
            type: entities.type,
            title: entities.title,
            parentId: entities.parentId,
            projectId: entities.projectId,
            restricted: entities.restricted,
            version: entities.version,
            createdBy: entities.createdBy,
          })
          .from(entities)
          .where(and(eq(entities.id, id), eq(entities.type, type), isNull(entities.deletedAt)))
          .for("update")
          .pipe(
            Effect.map((rows) => rows[0] as EntityRow | undefined),
            Effect.orDie,
          ),
      touch: (id, changes) =>
        db
          .update(entities)
          .set({ ...changes, updatedAt: new Date(), version: sql`${entities.version} + 1` })
          .where(eq(entities.id, id))
          .returning({ version: entities.version })
          .pipe(
            Effect.map((rows) => rows[0]!.version),
            Effect.orDie,
          ),
      softDelete: (id) =>
        db
          .update(entities)
          .set({
            deletedAt: new Date(),
            updatedAt: new Date(),
            version: sql`${entities.version} + 1`,
          })
          .where(eq(entities.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      // Each level asks the `parent_id` index for the children of the rows found so far. A plain join
      // lets the planner, which expects thousands of rows from the recursion, hash the whole table
      // instead; `offset 0` keeps the lateral subquery a per-row index probe.
      softDeleteTree: (id, at) =>
        db
          .execute(
            sql`
              with recursive tree(id) as (
                select id from entities where id = ${id} and deleted_at is null
                union all
                select c.id from tree t cross join lateral (
                  select e.id from entities e where e.parent_id = t.id and e.deleted_at is null offset 0
                ) c
              ) cycle id set is_cycle using visited
              update entities
              set deleted_at = ${at}, updated_at = ${at}, version = entities.version + 1
              where id in (select id from tree)`,
          )
          .pipe(Effect.asVoid, Effect.orDie),
      restoreTree: (id, at) =>
        db
          .execute<{ restored: number }>(
            sql`
              with recursive tree(id) as (
                select id from entities where id = ${id} and deleted_at = ${at}
                union all
                select c.id from tree t cross join lateral (
                  select e.id from entities e where e.parent_id = t.id and e.deleted_at = ${at} offset 0
                ) c
              ) cycle id set is_cycle using visited,
              restored as (
                update entities
                set deleted_at = null, updated_at = now(), version = entities.version + 1
                where id in (select id from tree)
                returning id
              ),
              -- Files the orphan job marked while they were in the trash count as kept again.
              kept as (
                update files set unreferenced_at = null
                where id in (select id from restored) and unreferenced_at is not null
              )
              select count(*)::int as restored from restored`,
          )
          .pipe(
            Effect.map((result) => result.rows[0]?.restored ?? 0),
            Effect.orDie,
          ),
    })
  }),
)
