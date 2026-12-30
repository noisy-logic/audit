/**
 * Visibility-filtered task lists, card details and the task detail view over Postgres.
 */
import {
  type NamedRow,
  type TaskPageKey,
  type TaskPageRequest,
  type TaskRow,
  type TaskRowFilter,
  type TaskSortField,
  TaskReads,
} from "@audit/application/tasks/ports"
import {
  boardColumns,
  comments,
  entities,
  labels,
  projects,
  references,
  savedFilters,
  taskAssignees,
  taskLabels,
  tasks,
  trailEvents,
  userProfiles,
  watchers,
} from "@audit/db/schema"
import type {
  BoardId,
  ColumnId,
  EntityId,
  LabelId,
  ProjectId,
  TaskId,
  UserId,
} from "@audit/domain/ids"
import type { Actor } from "@audit/domain/actor"
import type { ResourceRole } from "@audit/domain/roles"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { Priority, RelationKind } from "@audit/domain/tasks/schema"
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  type SQL,
  sql,
} from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import { Effect, Layer } from "effect"
import { Db } from "../../database.ts"
import { rolesOnEntities } from "../access.ts"
import { projectSlugFor, visibilityCondition } from "../authz.ts"
import { carriesTags } from "../tags.ts"
import { commentColumns, toComment } from "./comments.ts"

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (char) => `\\${char}`)

/** `filter` as SQL over `tasks`/`entities`/`boardColumns`. */
const filterConditions = (filter: TaskRowFilter) => {
  const conditions: Array<SQL | undefined> = []
  if (filter.id !== undefined) conditions.push(eq(tasks.id, filter.id))
  if (filter.ids !== undefined) {
    conditions.push(filter.ids.length === 0 ? sql`false` : inArray(tasks.id, [...filter.ids]))
  }
  if (filter.boardId !== undefined) conditions.push(eq(tasks.boardId, filter.boardId))
  if (filter.columnId !== undefined) conditions.push(eq(tasks.columnId, filter.columnId))
  if (filter.projectId !== undefined) conditions.push(eq(tasks.projectId, filter.projectId))
  if (filter.number !== undefined) conditions.push(eq(tasks.number, filter.number))
  if (filter.parentId !== undefined) conditions.push(eq(entities.parentId, filter.parentId))
  if (filter.open === true) conditions.push(isNull(tasks.completedAt))
  if (filter.completed !== undefined) {
    conditions.push(filter.completed ? isNotNull(tasks.completedAt) : isNull(tasks.completedAt))
  }
  if (filter.dueFrom !== undefined) conditions.push(gte(tasks.dueAt, filter.dueFrom))
  if (filter.dueTo !== undefined) conditions.push(lt(tasks.dueAt, filter.dueTo))
  if (filter.updatedFrom !== undefined) conditions.push(gte(entities.updatedAt, filter.updatedFrom))
  if (filter.updatedTo !== undefined) conditions.push(lt(entities.updatedAt, filter.updatedTo))
  if (filter.assigneeId !== undefined) {
    conditions.push(
      sql`exists (select 1 from ${taskAssignees} where ${taskAssignees.taskId} = ${tasks.id} and ${taskAssignees.userId} = ${filter.assigneeId})`,
    )
  }
  if (filter.labelId !== undefined) {
    conditions.push(
      sql`exists (select 1 from ${taskLabels} where ${taskLabels.taskId} = ${tasks.id} and ${taskLabels.labelId} = ${filter.labelId})`,
    )
  }
  if (filter.tags !== undefined && filter.tags.length > 0) {
    conditions.push(carriesTags(sql`${tasks.id}`, filter.tags))
  }
  if (filter.priority !== undefined) conditions.push(eq(tasks.priority, filter.priority))
  if (filter.category !== undefined) conditions.push(eq(boardColumns.category, filter.category))
  if (filter.noDue === true) conditions.push(isNull(tasks.dueAt))
  if (filter.settledSince !== undefined) {
    conditions.push(
      sql`(${boardColumns.category} not in ('done', 'canceled') or ${entities.updatedAt} >= ${filter.settledSince})`,
    )
  }
  if (filter.dueAfter !== undefined) conditions.push(gte(tasks.dueAt, filter.dueAfter))
  if (filter.dueBefore !== undefined) conditions.push(lt(tasks.dueAt, filter.dueBefore))
  for (const word of filter.words ?? []) {
    const inTitle = sql`${entities.title} ilike ${`%${escapeLike(word.text)}%`}`
    conditions.push(
      word.number === undefined ? inTitle : sql`(${inTitle} or ${tasks.number} = ${word.number})`,
    )
  }
  if (filter.mentioning !== undefined) {
    const me = filter.mentioning
    conditions.push(
      sql`(exists (select 1 from ${taskAssignees} where ${taskAssignees.taskId} = ${tasks.id} and ${taskAssignees.userId} = ${me})
          or exists (select 1 from ${comments} join "references" on "references"."source_id" = ${comments.id}
            where ${comments.targetId} = ${tasks.id} and "references"."kind" = 'mention' and "references"."target_id" = ${me}))`,
    )
  }
  return conditions
}

const named = <Id extends string>(rows: ReadonlyArray<{ id: string; name: string }>) =>
  rows.map((row): NamedRow<Id> => ({ id: row.id as Id, name: row.name }))

/**
 * Card columns of a task row as `viewer` reads it; the description is left out, being large. The
 * project's slug only for who may see the project: a task or board shared alone names no project.
 */
const taskFields = (viewer: Actor) => ({
  id: tasks.id,
  boardId: tasks.boardId,
  columnId: tasks.columnId,
  columnCategory: boardColumns.category,
  projectId: tasks.projectId,
  projectSlug: projectSlugFor(viewer, sql`${projects.id}`, sql`${projects.slug}`),
  number: tasks.number,
  title: entities.title,
  priority: tasks.priority,
  position: tasks.position,
  startAt: tasks.startAt,
  dueAt: tasks.dueAt,
  estimate: tasks.estimate,
  completedAt: tasks.completedAt,
  parentId: entities.parentId,
  creatorId: entities.createdBy,
  restricted: entities.restricted,
  version: entities.version,
  updatedAt: entities.updatedAt,
})

interface TaskFieldsRow {
  readonly id: string
  readonly boardId: string
  readonly columnId: string
  readonly columnCategory: string
  readonly projectId: string
  readonly projectSlug: string | null
  readonly number: number
  readonly title: string
  readonly priority: string
  readonly position: string
  readonly startAt: Date | null
  readonly dueAt: Date | null
  readonly estimate: number | null
  readonly completedAt: Date | null
  readonly parentId: string | null
  readonly creatorId: string | null
  readonly restricted: boolean
  readonly version: number
  readonly updatedAt: Date
}

const toTaskRow = (row: TaskFieldsRow): TaskRow => ({
  id: row.id as TaskId,
  boardId: row.boardId as BoardId,
  columnId: row.columnId as ColumnId,
  columnCategory: row.columnCategory as ColumnCategory,
  projectId: row.projectId as ProjectId,
  projectSlug: row.projectSlug,
  number: row.number,
  title: row.title,
  priority: row.priority as Priority,
  position: row.position,
  startAt: row.startAt,
  dueAt: row.dueAt,
  estimate: row.estimate,
  completedAt: row.completedAt,
  // A top-level task hangs off its board, which is no parent task.
  parentId: row.parentId === row.boardId ? null : (row.parentId as TaskId | null),
  creatorId: row.creatorId as UserId | null,
  restricted: row.restricted,
  version: row.version,
  updatedAt: row.updatedAt,
})

/** Live tasks `viewer` can see that match `filter`. */
const visibleTasks = (viewer: Actor, filter: TaskRowFilter) =>
  and(
    isNull(entities.deletedAt),
    visibilityCondition(viewer, sql`${entities.id}`),
    ...filterConditions(filter),
  )

/** Byte order, matching how positions compare in the application. */
const positionOrder = sql`${tasks.position} collate "C"`

const PRIORITY_RANK = sql`case ${tasks.priority} when 'none' then 0 when 'low' then 1 when 'medium' then 2 when 'high' then 3 when 'urgent' then 4 end`

const isoText = (column: SQL | typeof tasks.dueAt | typeof entities.updatedAt) =>
  sql<string | null>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

/**
 * Due date, missing ones last, then priority, most urgent first, as one text that sorts byte by
 * byte: My tasks' order within a category, kept in a cursor as one value.
 */
const DUE_THEN_PRIORITY = sql<string>`(coalesce(${isoText(tasks.dueAt)}, '9999-12-31T23:59:59.999999Z') || ':' || (4 - ${PRIORITY_RANK})::text) collate "C"`

interface SortSpec {
  /** The sort expression. */
  readonly expr: SQL
  /** The expression as cursor text. */
  readonly text: SQL<string | null>
  /** Cursor text back to a value comparable with `expr`. */
  readonly value: (text: string) => SQL
  /** Only `dueAt` can be null. */
  readonly nullable: boolean
}

/**
 * The board's order of columns, as one text that sorts byte by byte: the column's position, then
 * its id, apart columns of several boards at one position. `chr(1)` sorts before every character
 * a position or an id holds.
 */
const COLUMN_ORDER = sql<string>`(${boardColumns.position} || chr(1) || ${boardColumns.id}::text) collate "C"`

const sortSpecs: Record<TaskSortField, SortSpec> = {
  // The board's order: column by column, then each column's own (the position tie-breaker).
  position: {
    expr: COLUMN_ORDER,
    text: COLUMN_ORDER,
    value: (text) => sql`${text}::text collate "C"`,
    nullable: false,
  },
  priority: {
    expr: PRIORITY_RANK,
    text: sql<string>`(${PRIORITY_RANK})::text`,
    value: (text) => sql`${text}::int`,
    nullable: false,
  },
  number: {
    expr: sql`${tasks.number}`,
    text: sql<string>`${tasks.number}::text`,
    value: (text) => sql`${text}::int`,
    nullable: false,
  },
  updatedAt: {
    expr: sql`${entities.updatedAt}`,
    text: isoText(entities.updatedAt),
    value: (text) => sql`${text}::timestamptz`,
    nullable: false,
  },
  dueAt: {
    expr: sql`${tasks.dueAt}`,
    text: isoText(tasks.dueAt),
    value: (text) => sql`${text}::timestamptz`,
    nullable: true,
  },
  due: {
    expr: DUE_THEN_PRIORITY,
    text: DUE_THEN_PRIORITY,
    value: (text) => sql`${text}::text collate "C"`,
    nullable: false,
  },
}

/** After `key` on the position and id tie-breakers. */
const afterTie = (key: TaskPageKey) =>
  sql`(${positionOrder} > ${key.position} or (${tasks.position} = ${key.position} and ${tasks.id} > ${key.id}))`

/**
 * Rows after `key` in the page order. Postgres sorts nulls last ascending and first descending,
 * the order the conditions below follow for a missing due date.
 */
const afterKey = (page: TaskPageRequest, key: TaskPageKey): SQL => {
  // A board column's further pages: one column, so its order alone.
  if (page.sort === "position" && key.value === null) return afterTie(key)
  const spec = sortSpecs[page.sort]
  const ascending = page.dir === "asc"
  if (key.value === null) {
    return ascending
      ? sql`(${spec.expr} is null and ${afterTie(key)})`
      : sql`(${spec.expr} is not null or (${spec.expr} is null and ${afterTie(key)}))`
  }
  const value = spec.value(key.value)
  const beyond = ascending
    ? spec.nullable
      ? sql`(${spec.expr} > ${value} or ${spec.expr} is null)`
      : sql`${spec.expr} > ${value}`
    : sql`${spec.expr} < ${value}`
  return sql`(${beyond} or (${spec.expr} = ${value} and ${afterTie(key)}))`
}

const pageOrder = (page: TaskPageRequest): SQL[] => {
  const ties = [asc(positionOrder), asc(tasks.id)]
  const { expr } = sortSpecs[page.sort]
  return [page.dir === "asc" ? asc(expr) : desc(expr), ...ties]
}

export const TaskReadsLive = Layer.effect(
  TaskReads,
  Effect.gen(function* () {
    const db = yield* Db

    const listTasks = (viewer: Actor, filter: TaskRowFilter) =>
      db
        .select(taskFields(viewer))
        .from(tasks)
        .innerJoin(entities, eq(entities.id, tasks.id))
        .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(visibleTasks(viewer, filter))
        .pipe(
          Effect.map((rows) => rows.map(toTaskRow)),
          Effect.orDie,
        )

    return TaskReads.of({
      listTasks,

      listTaskPage: (viewer, filter, page) =>
        db
          .select({
            ...taskFields(viewer),
            sortValue: sortSpecs[page.sort].text,
          })
          .from(tasks)
          .innerJoin(entities, eq(entities.id, tasks.id))
          .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(
            and(
              visibleTasks(viewer, filter),
              page.after === undefined ? undefined : afterKey(page, page.after),
            ),
          )
          .orderBy(...pageOrder(page))
          .limit(page.limit + 1)
          .pipe(
            Effect.map((rows) => {
              const kept = rows.slice(0, page.limit)
              const last = kept.at(-1)
              const next: TaskPageKey | null =
                rows.length > page.limit && last !== undefined
                  ? { value: last.sortValue, position: last.position, id: last.id as TaskId }
                  : null
              return { rows: kept.map(toTaskRow), next }
            }),
            Effect.orDie,
          ),

      listBoardHeads: (viewer, filter, limit) =>
        Effect.gen(function* () {
          const ranked = db
            .select({
              id: tasks.id,
              columnId: tasks.columnId,
              rank: sql<number>`row_number() over (partition by ${tasks.columnId} order by ${positionOrder}, ${tasks.id})`.as(
                "rank",
              ),
              total: sql<number>`(count(*) over (partition by ${tasks.columnId}))::int`.as("total"),
            })
            .from(tasks)
            .innerJoin(entities, eq(entities.id, tasks.id))
            .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
            .where(visibleTasks(viewer, filter))
            .as("ranked")
          const heads = yield* db
            .select({ id: ranked.id, columnId: ranked.columnId, total: ranked.total })
            .from(ranked)
            .where(lte(ranked.rank, limit))
          const totals = new Map<ColumnId, number>()
          for (const head of heads) totals.set(head.columnId as ColumnId, head.total)
          const rows =
            heads.length === 0
              ? []
              : yield* listTasks(viewer, { ids: heads.map((head) => head.id as TaskId) })
          return {
            rows,
            totals: [...totals].map(([columnId, total]) => ({ columnId, total })),
          }
        }).pipe(Effect.orDie),

      countByCategory: (viewer, filter) =>
        db
          .select({ category: boardColumns.category, total: sql<number>`count(*)::int` })
          .from(tasks)
          .innerJoin(entities, eq(entities.id, tasks.id))
          .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(visibleTasks(viewer, filter))
          .groupBy(boardColumns.category)
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({ category: row.category as ColumnCategory, total: row.total })),
            ),
            Effect.orDie,
          ),

      listCategoryTargets: (viewer, filter) => {
        const boards = db
          .selectDistinct({ boardId: tasks.boardId })
          .from(tasks)
          .innerJoin(entities, eq(entities.id, tasks.id))
          .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(visibleTasks(viewer, filter))
        const first = alias(boardColumns, "target")
        return db
          .selectDistinctOn([first.boardId, first.category], {
            boardId: first.boardId,
            category: first.category,
            columnId: first.id,
          })
          .from(first)
          .where(inArray(first.boardId, boards))
          .orderBy(first.boardId, first.category, sql`${first.position} collate "C"`)
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                boardId: row.boardId as BoardId,
                category: row.category as ColumnCategory,
                columnId: row.columnId as ColumnId,
              })),
            ),
            Effect.orDie,
          )
      },

      findDescription: (taskId) =>
        db
          .select({ description: tasks.description })
          .from(tasks)
          .where(eq(tasks.id, taskId))
          .pipe(
            Effect.map((rows) => rows[0]?.description ?? null),
            Effect.orDie,
          ),

      listAssigneesOf: (taskIds) =>
        db
          .select({ taskId: taskAssignees.taskId, userId: taskAssignees.userId })
          .from(taskAssignees)
          .where(inArray(taskAssignees.taskId, [...taskIds]))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({ taskId: row.taskId as TaskId, userId: row.userId as UserId })),
            ),
            Effect.orDie,
          ),

      listLabelsOf: (taskIds) =>
        db
          .select({ taskId: taskLabels.taskId, labelId: taskLabels.labelId })
          .from(taskLabels)
          .innerJoin(labels, eq(labels.id, taskLabels.labelId))
          .where(inArray(taskLabels.taskId, [...taskIds]))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                taskId: row.taskId as TaskId,
                labelId: row.labelId as LabelId,
              })),
            ),
            Effect.orDie,
          ),

      countSubtasks: (viewer, parentIds) =>
        db
          .select({
            parentId: entities.parentId,
            total: sql<number>`count(*)::int`,
            done: sql<number>`count(${tasks.completedAt})::int`,
          })
          .from(tasks)
          .innerJoin(entities, eq(entities.id, tasks.id))
          .where(
            and(
              inArray(entities.parentId, [...parentIds]),
              isNull(entities.deletedAt),
              visibilityCondition(viewer, sql`${entities.id}`),
            ),
          )
          .groupBy(entities.parentId)
          .pipe(
            Effect.map((rows) => rows.map((row) => ({ ...row, parentId: row.parentId as TaskId }))),
            Effect.orDie,
          ),

      rolesOn: (userId, taskIds) =>
        db
          .execute<{ entity_id: string; role: ResourceRole }>(rolesOnEntities([userId], taskIds))
          .pipe(
            Effect.map(
              (result) =>
                new Map(result.rows.map((row) => [row.entity_id as TaskId, row.role] as const)),
            ),
            Effect.orDie,
          ),
      countComments: (taskIds) =>
        db
          .select({ targetId: comments.targetId, count: sql<number>`count(*)::int` })
          .from(comments)
          .innerJoin(entities, eq(entities.id, comments.id))
          .where(and(inArray(comments.targetId, [...taskIds]), isNull(entities.deletedAt)))
          .groupBy(comments.targetId)
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({ taskId: row.targetId as TaskId, count: row.count })),
            ),
            Effect.orDie,
          ),

      listColumnNames: (columnIds) =>
        db
          .select({ id: boardColumns.id, name: boardColumns.name })
          .from(boardColumns)
          .where(inArray(boardColumns.id, [...columnIds]))
          .pipe(Effect.map(named<ColumnId>), Effect.orDie),

      listDisplayNames: (userIds) =>
        db
          .select({ id: userProfiles.userId, name: userProfiles.displayName })
          .from(userProfiles)
          .where(inArray(userProfiles.userId, [...userIds]))
          .pipe(Effect.map(named<UserId>), Effect.orDie),

      listLabelNames: (labelIds) =>
        db
          .select({ id: labels.id, name: labels.name })
          .from(labels)
          .where(inArray(labels.id, [...labelIds]))
          .pipe(Effect.map(named<LabelId>), Effect.orDie),

      listBoardColumns: (boardId) =>
        db
          .select({
            id: boardColumns.id,
            name: boardColumns.name,
            category: boardColumns.category,
            position: boardColumns.position,
            wipLimit: boardColumns.wipLimit,
          })
          .from(boardColumns)
          .where(eq(boardColumns.boardId, boardId))
          .orderBy(asc(sql`${boardColumns.position} collate "C"`))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                ...row,
                id: row.id as ColumnId,
                category: row.category as ColumnCategory,
              })),
            ),
            Effect.orDie,
          ),

      listRelations: (taskId) =>
        Effect.gen(function* () {
          // The WHERE clause limits rows to the three task-to-task kinds; the cast names that subset.
          const kind = sql<RelationKind>`${references.kind}`
          const kinds = ["blocks", "relates", "duplicates"] as const
          const outgoing = yield* db
            .select({ kind, targetId: references.targetId })
            .from(references)
            .where(and(eq(references.sourceId, taskId), inArray(references.kind, [...kinds])))
          const incoming = yield* db
            .select({ kind, targetId: references.sourceId })
            .from(references)
            .where(and(eq(references.targetId, taskId), inArray(references.kind, [...kinds])))
          return [
            ...outgoing.map((row) => ({
              kind: row.kind,
              targetId: row.targetId as EntityId,
              direction: "outgoing" as const,
            })),
            ...incoming.map((row) => ({
              kind: row.kind,
              targetId: row.targetId as EntityId,
              direction: "incoming" as const,
            })),
          ]
        }).pipe(Effect.orDie),

      listWatchers: (entityId) =>
        db
          .select({ userId: watchers.userId })
          .from(watchers)
          .where(eq(watchers.entityId, entityId))
          .pipe(
            Effect.map((rows) => rows.map((row) => row.userId as UserId)),
            Effect.orDie,
          ),

      listComments: (taskId) =>
        db
          .select(commentColumns)
          .from(comments)
          .innerJoin(entities, eq(entities.id, comments.id))
          .where(and(eq(comments.targetId, taskId), isNull(entities.deletedAt)))
          .orderBy(asc(entities.createdAt))
          .pipe(
            Effect.map((rows) => rows.map(toComment)),
            Effect.orDie,
          ),

      listActivity: (entityId, limit) =>
        db
          .select({
            id: trailEvents.id,
            action: trailEvents.action,
            actorId: trailEvents.actorId,
            at: trailEvents.at,
            diff: trailEvents.diff,
            reason: sql<unknown>`${trailEvents.meta} -> 'details' -> 'reason'`,
            details: sql<unknown>`${trailEvents.meta} -> 'details'`,
          })
          .from(trailEvents)
          .where(eq(trailEvents.entityId, entityId))
          .orderBy(desc(trailEvents.at))
          .limit(limit)
          .pipe(
            Effect.map((rows) =>
              rows.map((event) => ({
                id: String(event.id),
                action: event.action,
                actorId: (event.actorId as UserId | null) ?? null,
                createdAt: event.at,
                diff: event.diff,
                reason: event.reason,
                details: event.details,
              })),
            ),
            Effect.orDie,
          ),

      listSavedFilters: (userId, projectId) =>
        db
          .select({
            id: savedFilters.id,
            projectId: savedFilters.projectId,
            name: savedFilters.name,
            filter: savedFilters.filter,
          })
          .from(savedFilters)
          .where(and(eq(savedFilters.userId, userId), eq(savedFilters.projectId, projectId)))
          .orderBy(asc(savedFilters.name))
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                ...row,
                id: row.id as EntityId,
                projectId: row.projectId as ProjectId | null,
              })),
            ),
            Effect.orDie,
          ),
    })
  }),
)
