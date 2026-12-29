/**
 * Shared task reads. Every list goes through `taskRows`, which applies the caller's visibility, so
 * no query can leak a restricted task by forgetting a check.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { ValidationError } from "@audit/domain/errors"
import type { TaskId, UserId } from "@audit/domain/ids"
import { minimumRole } from "@audit/domain/permissions"
import { type ResourceRole, roleAtLeast } from "@audit/domain/roles"
import { taskRef } from "@audit/domain/projects/refs"
import { parseTagQuery } from "@audit/domain/tags/schema"
import {
  dueWindow,
  searchWords,
  todayIn,
  type TaskCard,
  type TaskFilter,
} from "@audit/domain/tasks/schema"
import { Effect } from "effect"
import { type TaskRow, type TaskRowFilter, TaskReads } from "./ports.ts"
import { TagStore } from "../tags/ports.ts"
import { IdentityStore } from "../identity/ports.ts"

/** Visible, live tasks matching `filter`, in no particular order. */
export const taskRows = (filter: TaskRowFilter) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const actor = yield* CurrentActor
    return yield* reads.listTasks(actor, filter)
  })

/** Today for `userId`, in their profile's time zone; UTC's for an actor without a profile. */
const todayOf = (userId: UserId | null) =>
  Effect.gen(function* () {
    if (userId === null) return todayIn("UTC")
    const profile = yield* (yield* IdentityStore).findProfile(userId)
    return todayIn(profile?.timezone ?? "UTC")
  })

/** Converts a `TaskFilter` to row conditions. `mentionsMe` needs the caller's id. */
export const filterConditions = (filter: TaskFilter) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor
    const me = actorUserId(actor)
    const { text, tags: named } = parseTagQuery(filter.text ?? "")
    const words = searchWords(text)
    const tags = [...new Set([...(filter.tag === undefined ? [] : [filter.tag]), ...named])]
    // A preset is read on the asker's today, in their profile's zone; with explicit bounds too,
    // both hold.
    const window = filter.due === undefined ? undefined : dueWindow(filter.due, yield* todayOf(me))
    const after = [filter.dueAfter, window?.dueAfter].filter((day) => day !== undefined)
    const before = [filter.dueBefore, window?.dueBefore].filter((day) => day !== undefined)
    const conditions: TaskRowFilter = {
      ...(filter.assigneeId === undefined ? {} : { assigneeId: filter.assigneeId }),
      ...(filter.labelId === undefined ? {} : { labelId: filter.labelId }),
      ...(tags.length === 0 ? {} : { tags }),
      ...(filter.priority === undefined ? {} : { priority: filter.priority }),
      ...(filter.category === undefined ? {} : { category: filter.category }),
      ...(filter.due === "none" ? { noDue: true as const } : {}),
      ...(after.length === 0 ? {} : { dueAfter: yield* latest("dueAfter", after) }),
      ...(before.length === 0 ? {} : { dueBefore: yield* earliest("dueBefore", before) }),
      ...(words.length === 0 ? {} : { words }),
      ...(filter.mentionsMe === true && me !== null ? { mentioning: me } : {}),
      ...(filter.completed === undefined ? {} : { completed: filter.completed }),
    }
    return conditions
  })

const parseDates = (field: string, values: ReadonlyArray<string>) =>
  Effect.forEach(values, (value) =>
    Effect.gen(function* () {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) {
        return yield* new ValidationError({ message: `${field} must be a date`, field })
      }
      return date.getTime()
    }),
  )

/** The latest of the lower bounds and the earliest of the upper ones: every bound holds. */
const latest = (field: string, values: ReadonlyArray<string>) =>
  Effect.map(parseDates(field, values), (times) => new Date(Math.max(...times)))
const earliest = (field: string, values: ReadonlyArray<string>) =>
  Effect.map(parseDates(field, values), (times) => new Date(Math.min(...times)))

/** Builds cards for rows with batched lookups for assignees, labels, subtasks and comments. */
export const toCards = (rows: ReadonlyArray<TaskRow>) =>
  Effect.map(cardsAndRoles(rows), ({ cards }) => cards)

/**
 * `toCards`, with the caller's role on each task it read to decide `canDelete`: a task's detail
 * takes its `myRole` from there instead of asking again.
 */
export const cardsAndRoles = (rows: ReadonlyArray<TaskRow>) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const ids = rows.map((row) => row.id)
    if (ids.length === 0) {
      return { cards: [] as TaskCard[], roles: new Map() as ReadonlyMap<TaskId, ResourceRole> }
    }
    const tags = yield* TagStore
    const actor = yield* CurrentActor
    const me = actorUserId(actor)
    // Subtasks name their parent, when it is one the caller may see.
    const parentIds = [
      ...new Set(rows.flatMap((row) => (row.parentId === null ? [] : [row.parentId]))),
    ]
    // The lookups are independent: one round trip's wait for all of them, not one each.
    const { assigneeRows, labelRows, tagRows, subtaskRows, commentRows, roles, parentRows } =
      yield* Effect.all(
        {
          assigneeRows: reads.listAssigneesOf(ids),
          labelRows: reads.listLabelsOf(ids),
          tagRows: tags.listTagsOf(ids),
          subtaskRows: reads.countSubtasks(actor, ids),
          commentRows: reads.countComments(ids),
          // Who may delete, as `canDeleteTask` decides it: the creator as an editor, else a manager.
          roles:
            me === null ? Effect.succeed(new Map<TaskId, ResourceRole>()) : reads.rolesOn(me, ids),
          parentRows:
            parentIds.length === 0
              ? Effect.succeed([] as ReadonlyArray<TaskRow>)
              : reads.listTasks(actor, { ids: parentIds }),
        },
        { concurrency: "unbounded" },
      )
    const parents = new Map(parentRows.map((parent) => [parent.id, parent.number] as const))
    const canDelete = (row: TaskRow) => {
      const role = roles.get(row.id)
      return (
        role !== undefined &&
        (roleAtLeast(role, minimumRole("task.delete")) ||
          (row.creatorId === me && roleAtLeast(role, minimumRole("task.delete_own"))))
      )
    }

    const assignees = groupBy(assigneeRows, (row) => row.taskId)
    const labelIds = groupBy(labelRows, (row) => row.taskId)
    const tagPaths = groupBy(tagRows, (row) => row.entityId)
    const subtasks = new Map(subtaskRows.map((row) => [row.parentId, row]))
    const commentCounts = new Map(commentRows.map((row) => [row.taskId, row.count]))

    const cards = rows.map((row): TaskCard => ({
      id: row.id,
      number: row.number,
      ref: row.projectSlug === null ? null : taskRef(row.projectSlug, row.number),
      projectId: row.projectId,
      projectSlug: row.projectSlug,
      boardId: row.boardId,
      columnId: row.columnId,
      columnCategory: row.columnCategory,
      title: row.title,
      priority: row.priority,
      position: row.position,
      assignees: (assignees.get(row.id) ?? []).map((item) => item.userId),
      labels: (labelIds.get(row.id) ?? []).map((item) => item.labelId),
      tags: (tagPaths.get(row.id) ?? []).map((item) => item.path),
      parentId: row.parentId,
      parentNumber: row.parentId === null ? null : (parents.get(row.parentId) ?? null),
      startAt: row.startAt,
      dueAt: row.dueAt,
      estimate: row.estimate,
      completedAt: row.completedAt,
      subtaskCount: subtasks.get(row.id)?.total ?? 0,
      subtasksDone: subtasks.get(row.id)?.done ?? 0,
      commentCount: commentCounts.get(row.id) ?? 0,
      version: row.version,
      updatedAt: row.updatedAt,
      canDelete: canDelete(row),
    }))
    return { cards, roles }
  })

const groupBy = <T, K>(items: ReadonlyArray<T>, key: (item: T) => K) => {
  const map = new Map<K, T[]>()
  for (const item of items) {
    const bucket = map.get(key(item))
    if (bucket === undefined) map.set(key(item), [item])
    else bucket.push(item)
  }
  return map
}
