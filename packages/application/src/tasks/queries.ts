import { CurrentActor } from "@audit/domain/actor"
import type { BoardId, ColumnId, ProjectId, TaskId, UserId } from "@audit/domain/ids"
import { minimumRole } from "@audit/domain/permissions"
import { roleAtLeast } from "@audit/domain/roles"
import {
  type BoardColumnQuery,
  type BoardViewQuery,
  ListTasksQuery,
  type ListTasksPageQuery,
  type MyTasksCategoryQuery,
  type MyTasksFilter,
  type MyTasksListQuery,
  type MyTasksQuery,
  RECENT_SETTLED_DAYS,
  type Relation,
  type SavedFilter,
  TASK_PAGE_DEFAULT,
  type TaskCard,
  type TaskDetail,
  type TaskFilter,
  TaskSortField,
} from "@audit/domain/tasks/schema"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import { currentUser } from "../current-user.ts"
import { readReasons } from "../notifications/links.ts"
import { maskRichFields, maskRichText } from "../references.ts"
import { Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { projectLabels } from "../projects/queries.ts"
import { defaultBoardId } from "../projects/read.ts"
import { projectAt } from "../projects/slugs.ts"
import { taskRef } from "@audit/domain/projects/refs"
import { ColumnCategory } from "@audit/domain/projects/schema"
import { describeActivity } from "./activity.ts"
import { cardsAndRoles, filterConditions, taskRows, toCards } from "./cards.ts"
import {
  type TaskPageKey,
  TaskReads,
  type TaskRow,
  type TaskSortField as SortField,
} from "./ports.ts"

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// --- Page cursors -------------------------------------------------------------

/** A cursor carries its sort, so a cursor from another sort is rejected instead of misread. */
const CursorTuple = Schema.Tuple([
  TaskSortField,
  Schema.Literals(["asc", "desc"]),
  Schema.NullOr(Schema.String),
  Schema.String,
  Schema.String,
])

const decodeTuple = Schema.decodeUnknownOption(Schema.fromJsonString(CursorTuple))

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** `YYYY-MM-DDTHH:MM:SS.ffffffZ` naming a real instant, as the adapter writes timestamps. */
const isTimestampText = (text: string) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(text)) return false
  const millis = Date.parse(`${text.slice(0, 23)}Z`)
  return !Number.isNaN(millis) && new Date(millis).toISOString().slice(0, 23) === text.slice(0, 23)
}

/** Whether `value` is a sort value the adapter could have produced for `sort`. */
const validSortValue = (sort: SortField, value: string | null) => {
  switch (sort) {
    case "position": {
      // The column's position and id, `\u0001` between them; none within one board column.
      const [position, id, ...rest] = value?.split("\u0001") ?? []
      return (
        value === null ||
        (position !== "" && id !== undefined && /^[0-9a-f-]{36}$/.test(id) && rest.length === 0)
      )
    }
    case "priority":
    case "number":
      return value !== null && /^\d{1,9}$/.test(value)
    case "updatedAt":
      return value !== null && isTimestampText(value)
    case "dueAt":
      return value === null || isTimestampText(value)
    case "due":
      return value !== null && /^.{27}:[0-4]$/.test(value) && isTimestampText(value.slice(0, 27))
  }
}

const encodeCursor = (sort: SortField, dir: "asc" | "desc", key: TaskPageKey) =>
  Buffer.from(JSON.stringify([sort, dir, key.value, key.position, key.id])).toString("base64url")

const decodeCursor = (cursor: string, sort: SortField, dir: "asc" | "desc") =>
  Effect.gen(function* () {
    const decoded = decodeTuple(Buffer.from(cursor, "base64url").toString("utf8"))
    if (decoded._tag === "Some") {
      const [cursorSort, cursorDir, value, position, id] = decoded.value
      if (
        cursorSort === sort &&
        cursorDir === dir &&
        validSortValue(sort, value) &&
        UUID.test(id)
      ) {
        const key: TaskPageKey = { value, position, id: id as TaskId }
        return key
      }
    }
    return yield* new ValidationError({
      message: "cursor does not belong to this list; start again without it",
      field: "cursor",
    })
  })

interface Group {
  readonly key: string
  readonly label: string
  readonly tasks: TaskCard[]
}

/** Tasks belong to every group they match; unassigned and unlabelled tasks get their own group. */
const groupCards = (cards: ReadonlyArray<TaskCard>, groupBy: string) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    if (groupBy === "none") return [{ key: "all", label: "All tasks", tasks: [...cards] }]
    const groups = new Map<string, Group>()
    const add = (key: string, label: string, card: TaskCard) => {
      const group = groups.get(key) ?? { key, label, tasks: [] }
      group.tasks.push(card)
      groups.set(key, group)
    }
    if (groupBy === "column") {
      const ids = [...new Set(cards.map((card) => card.columnId))]
      const names = ids.length ? yield* reads.listColumnNames(ids) : []
      const nameOf = new Map<string, string>(names.map((row) => [row.id, row.name]))
      for (const card of cards) add(card.columnId, nameOf.get(card.columnId) ?? "", card)
    } else if (groupBy === "priority") {
      for (const card of cards) add(card.priority, card.priority, card)
    } else if (groupBy === "assignee") {
      const ids = [...new Set(cards.flatMap((card) => card.assignees))]
      const names = ids.length ? yield* reads.listDisplayNames(ids) : []
      const nameOf = new Map<string, string>(names.map((row) => [row.id, row.name]))
      for (const card of cards) {
        if (card.assignees.length === 0) add("none", "Unassigned", card)
        for (const userId of card.assignees) add(userId, nameOf.get(userId) ?? "", card)
      }
    } else {
      const ids = [...new Set(cards.flatMap((card) => card.labels))]
      const names = ids.length ? yield* reads.listLabelNames(ids) : []
      const nameOf = new Map<string, string>(names.map((row) => [row.id, row.name]))
      for (const card of cards) {
        if (card.labels.length === 0) add("none", "No label", card)
        for (const labelId of card.labels) add(labelId, nameOf.get(labelId) ?? "", card)
      }
    }
    return [...groups.values()]
  })

/**
 * Board columns with the first page of their visible, filtered cards (`limit` per column) and the
 * count of every matching card. WIP limits are warnings only.
 */
export const boardView = (boardId: BoardId, filter: TaskFilter & { readonly limit?: number }) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const authz = yield* Authz
    yield* authz.requireOn("board.read", boardId)
    const columns = yield* reads.listBoardColumns(boardId)
    const conditions = yield* filterConditions(filter)
    const heads = yield* reads.listBoardHeads(
      yield* CurrentActor,
      { ...conditions, boardId },
      filter.limit ?? TASK_PAGE_DEFAULT,
    )
    const totals = new Map(heads.totals.map((row) => [row.columnId, row.total]))
    const cards = yield* toCards(heads.rows)
    const ordered = cards.toSorted(
      (a, b) => compareText(a.position, b.position) || compareText(a.id, b.id),
    )
    return {
      boardId,
      columns: columns.map((column) => {
        const inColumn = ordered.filter((card) => card.columnId === column.id)
        const total = totals.get(column.id) ?? 0
        const last = inColumn.at(-1)
        return {
          id: column.id,
          name: column.name,
          category: column.category,
          position: column.position,
          wipLimit: column.wipLimit,
          overWipLimit: column.wipLimit !== null && total > column.wipLimit,
          taskCount: total,
          tasks: inColumn,
          nextCursor:
            total > inColumn.length && last !== undefined
              ? encodeCursor("position", "asc", {
                  value: null,
                  position: last.position,
                  id: last.id,
                })
              : null,
        }
      }),
    }
  })

/** A further page of one board column, continuing from the column's `nextCursor`. */
export const boardColumnTasks = (boardId: BoardId, columnId: ColumnId, query: BoardColumnQuery) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const authz = yield* Authz
    yield* authz.requireOn("board.read", boardId)
    const columns = yield* reads.listBoardColumns(boardId)
    if (!columns.some((column) => column.id === columnId)) {
      return yield* new NotFound({ entity: "column", id: columnId })
    }
    const conditions = yield* filterConditions(query)
    const after =
      query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor, "position", "asc")
    const page = yield* reads.listTaskPage(
      yield* CurrentActor,
      { ...conditions, boardId, columnId },
      { sort: "position", dir: "asc", after, limit: query.limit ?? TASK_PAGE_DEFAULT },
    )
    return {
      tasks: yield* toCards(page.rows),
      nextCursor: page.next === null ? null : encodeCursor("position", "asc", page.next),
    }
  })

/**
 * One task as the board shows it under `filter`, and the board's column counts under it: what a
 * client needs to patch its cached board after the task changed elsewhere, without reloading it.
 * The card is `null` when the caller cannot see the task or it does not match.
 */
export const boardCard = (boardId: BoardId, taskId: TaskId, filter: TaskFilter) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const authz = yield* Authz
    yield* authz.requireOn("board.read", boardId)
    const actor = yield* CurrentActor
    const conditions = { ...(yield* filterConditions(filter)), boardId }
    const rows = yield* reads.listTasks(actor, { ...conditions, id: taskId })
    const heads = yield* reads.listBoardHeads(actor, conditions, 1)
    const [card] = yield* toCards(rows)
    return {
      card: card ?? null,
      counts: heads.totals.map((row) => ({ columnId: row.columnId, taskCount: row.total })),
    }
  })

/** One page of the project's visible tasks, sorted, then grouped within the page. */
export const listTasks = (projectId: ProjectId, query: ListTasksPageQuery) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const authz = yield* Authz
    yield* authz.requireOn("project.read", projectId)
    const conditions = yield* filterConditions(query)
    const sort = query.sort ?? "position"
    const dir = query.sortDir ?? "asc"
    const after =
      query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor, sort, dir)
    const page = yield* reads.listTaskPage(
      yield* CurrentActor,
      { ...conditions, projectId },
      { sort, dir, after, limit: query.limit ?? TASK_PAGE_DEFAULT },
    )
    const cards = yield* toCards(page.rows)
    const counts = yield* reads.countByCategory(yield* CurrentActor, { ...conditions, projectId })
    return {
      groups: yield* groupCards(cards, query.groupBy ?? "none"),
      nextCursor: page.next === null ? null : encodeCursor(sort, dir, page.next),
      total: counts.reduce((sum, row) => sum + row.total, 0),
    }
  })

// --- My tasks ------------------------------------------------------------------

/**
 * My tasks' filters as row conditions: the list's, in one project when named, and done or
 * canceled tasks only while they changed recently. Visibility is applied by every read below
 * (`visibilityCondition`), so a filter never reaches a task the caller may not see.
 */
const myTasksConditions = (filter: MyTasksFilter) =>
  Effect.gen(function* () {
    yield* currentUser("task.read")
    const conditions = yield* filterConditions(filter)
    const settledSince = new Date(Date.now() - RECENT_SETTLED_DAYS * 86_400_000)
    return {
      ...conditions,
      ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
      settledSince,
    }
  })

/** My tasks by category: each one's first page by due date then priority, counts and targets. */
export const myTasksView = (query: MyTasksQuery) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const actor = yield* CurrentActor
    const { category: only, ...conditions } = yield* myTasksConditions(query)
    const limit = query.limit ?? TASK_PAGE_DEFAULT
    const shown = only === undefined ? ColumnCategory.literals : [only]
    const [pages, counts, targets] = yield* Effect.all(
      [
        Effect.forEach(shown, (category) =>
          reads.listTaskPage(
            actor,
            { ...conditions, category },
            { sort: "due", dir: "asc", after: undefined, limit },
          ),
        ),
        reads.countByCategory(actor, {
          ...conditions,
          ...(only === undefined ? {} : { category: only }),
        }),
        reads.listCategoryTargets(actor, conditions),
      ],
      { concurrency: "unbounded" },
    )
    const totals = new Map(counts.map((row) => [row.category, row.total]))
    const cards = yield* toCards(pages.flatMap((page) => page.rows))
    const byId = new Map(cards.map((card) => [card.id as string, card]))
    return {
      categories: shown.map((category, index) => {
        const page = pages[index]!
        return {
          category,
          taskCount: totals.get(category) ?? 0,
          tasks: page.rows.flatMap((row) => byId.get(row.id) ?? []),
          nextCursor: page.next === null ? null : encodeCursor("due", "asc", page.next),
        }
      }),
      targets,
    }
  })

/** A further page of one category of My tasks. */
export const myTasksCategory = (category: ColumnCategory, query: MyTasksCategoryQuery) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const conditions = yield* myTasksConditions(query)
    const after =
      query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor, "due", "asc")
    const page = yield* reads.listTaskPage(
      yield* CurrentActor,
      { ...conditions, category },
      { sort: "due", dir: "asc", after, limit: query.limit ?? TASK_PAGE_DEFAULT },
    )
    return {
      tasks: yield* toCards(page.rows),
      nextCursor: page.next === null ? null : encodeCursor("due", "asc", page.next),
    }
  })

/** My tasks as one sorted list, a page at a time, with the total under the filters. */
export const myTasksList = (query: MyTasksListQuery) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const actor = yield* CurrentActor
    const conditions = yield* myTasksConditions(query)
    const sort = query.sort ?? "due"
    const dir = query.sortDir ?? "asc"
    const after =
      query.cursor === undefined ? undefined : yield* decodeCursor(query.cursor, sort, dir)
    const [page, counts] = yield* Effect.all(
      [
        reads.listTaskPage(actor, conditions, {
          sort,
          dir,
          after,
          limit: query.limit ?? TASK_PAGE_DEFAULT,
        }),
        reads.countByCategory(actor, conditions),
      ],
      { concurrency: "unbounded" },
    )
    return {
      groups: [{ key: "all", label: "All tasks", tasks: yield* toCards(page.rows) }],
      nextCursor: page.next === null ? null : encodeCursor(sort, dir, page.next),
      total: counts.reduce((sum, row) => sum + row.total, 0),
    }
  })

/**
 * One task as My tasks under `filter` shows it, and every category's count: what a client needs
 * to patch its My tasks after the task changed elsewhere. `null` when the caller cannot see it
 * or it does not match.
 */
export const myTaskState = (taskId: TaskId, filter: MyTasksFilter) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const actor = yield* CurrentActor
    const conditions = yield* myTasksConditions(filter)
    const [rows, counts] = yield* Effect.all(
      [
        reads.listTasks(actor, { ...conditions, id: taskId }),
        reads.countByCategory(actor, conditions),
      ],
      { concurrency: "unbounded" },
    )
    const [card] = yield* toCards(rows)
    return {
      card: card ?? null,
      counts: counts.map((row) => ({ category: row.category, taskCount: row.total })),
    }
  })

/**
 * Full task view for the detail panel. Relations to tasks the caller cannot see are left out, so
 * nothing about them (id, kind, direction) leaks.
 */
export const taskDetail = (taskId: TaskId) =>
  Effect.gen(function* () {
    const [row] = yield* taskRows({ id: taskId })
    if (!row) return yield* new NotFound({ entity: "task", id: taskId })
    return yield* detailOf(row)
  })

/**
 * The detail of a task the caller sees (`taskRows` checked it): its role on the task, read with its
 * card, is the one access check, and every part is read at once.
 */
const detailOf = (row: TaskRow) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const me = yield* currentUser("task.read")
    const taskId = row.id
    const { card, watcherIds, description, relations, comments, activity } = yield* Effect.all(
      {
        card: cardsAndRoles([row]),
        watcherIds: reads.listWatchers(taskId),
        description: Effect.flatMap(reads.findDescription(taskId), maskRichText),
        relations: relationsOf(taskId),
        comments: Effect.flatMap(reads.listComments(taskId), (found) =>
          maskRichFields(found, ["body", "anchor"]),
        ),
        activity: activityOf(me, row),
      },
      { concurrency: "unbounded" },
    )
    const myRole = card.roles.get(taskId)
    const [cardOf] = card.cards
    if (myRole === undefined || !cardOf) return yield* new NotFound({ entity: "task", id: taskId })
    if (!roleAtLeast(myRole, minimumRole("task.read"))) {
      return yield* new Forbidden({
        action: "task.read",
        message: `task.read needs the ${minimumRole("task.read")} role`,
      })
    }
    const detail: TaskDetail = {
      ...cardOf,
      description,
      creatorId: row.creatorId,
      watching: watcherIds.includes(me),
      watchers: [...watcherIds],
      relations,
      comments: [...comments],
      activity: [...activity],
      myRole,
    }
    return detail
  })

/** The task's relations to tasks the caller may see. */
const relationsOf = (taskId: TaskId) =>
  Effect.gen(function* () {
    const targets = yield* (yield* TaskReads).listRelations(taskId)
    if (targets.length === 0) return []
    const visibleTargets = yield* taskRows({
      ids: targets.map((target) => target.targetId as TaskId),
    })
    const byId = new Map(visibleTargets.map((other) => [other.id as string, other]))
    const relations: Array<Relation> = []
    for (const target of targets) {
      const other = byId.get(target.targetId)
      if (other === undefined) continue
      relations.push({
        kind: target.kind,
        direction: target.direction,
        targetId: target.targetId,
        number: other.number,
        projectSlug: other.projectSlug,
        ref: other.projectSlug === null ? null : taskRef(other.projectSlug, other.number),
        title: other.title,
      })
    }
    return relations
  })

/** The task's last 50 activity entries, each with its reason and changes in the caller's words. */
const activityOf = (me: UserId, row: TaskRow) =>
  Effect.gen(function* () {
    const entries = yield* (yield* TaskReads).listActivity(row.id, 50)
    const [reasons, changes] = yield* Effect.all(
      [
        readReasons(
          me,
          entries.map((entry) => entry.reason),
        ),
        describeActivity(entries, row),
      ],
      { concurrency: "unbounded" },
    )
    return entries.map(({ reason: _stored, details: _details, ...entry }, at) => {
      const reason = reasons[at]
      const changed = changes[at] ?? []
      return {
        ...entry,
        ...(reason === null || reason === undefined ? {} : { reason }),
        ...(changed.length === 0 ? {} : { changes: changed }),
      }
    })
  })

export const taskByNumber = (projectId: ProjectId, number: number) =>
  Effect.gen(function* () {
    const [row] = yield* taskRows({ projectId, number })
    if (!row) return yield* new NotFound({ entity: "task", id: `${number}` })
    return yield* detailOf(row)
  })

export const subtasksOf = (taskId: TaskId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("task.read", taskId)
    return yield* toCards(yield* taskRows({ parentId: taskId }))
  })

/**
 * A task's page by its address (`engineering`, `#34`): the task and its subtasks in one answer, so
 * the page's boot script can ask for it before the app knows the project's id. The task's row is
 * read once, and its subtasks beside its detail: `taskRows` shows only what the caller may see.
 */
export const taskPage = (address: string, number: number) =>
  Effect.gen(function* () {
    const found = yield* projectAt(address)
    const [row] = yield* taskRows({ projectId: found.projectId, number })
    if (!row) return yield* new NotFound({ entity: "task", id: `${number}` })
    return yield* Effect.all(
      {
        task: detailOf(row),
        subtasks: Effect.flatMap(taskRows({ parentId: row.id }), toCards),
      },
      { concurrency: "unbounded" },
    )
  })

export const savedFiltersOf = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const reads = yield* TaskReads
    const userId = yield* currentUser("saved_filter.read")
    const rows = yield* reads.listSavedFilters(userId, projectId)
    return yield* Effect.forEach(rows, (row) =>
      Schema.decodeUnknownEffect(ListTasksQuery)(row.filter).pipe(
        Effect.map((filter): SavedFilter => ({
          id: row.id,
          projectId: row.projectId,
          name: row.name,
          filter,
        })),
        Effect.orDie,
      ),
    )
  })

/**
 * The board page of the project at this address (`projectAt`: its slug in any case, or an old one
 * for people who may see it): its default board with the first page of each column, its labels and
 * the caller's saved filters, with the canonical `slug` for the page to correct its address.
 * Projects seen as metadata only are not found, as on the page.
 */
export const boardPage = (address: string, query: BoardViewQuery) =>
  Effect.gen(function* () {
    const found = yield* projectAt(address)
    const { view, labels, savedFilters } = yield* Effect.all(
      {
        view: Effect.flatMap(defaultBoardId(found.projectId), (boardId) =>
          boardId === null ? Effect.succeed(null) : boardView(boardId, query),
        ),
        labels: projectLabels(found.projectId),
        savedFilters: savedFiltersOf(found.projectId),
      },
      { concurrency: "unbounded" },
    )
    return { projectId: found.projectId, slug: found.slug, view, labels, savedFilters }
  })

/**
 * The task list page of the project at this address, as `boardPage` is for the board: its first
 * page of tasks under `query`, its labels and the caller's saved filters, read together.
 */
export const listPage = (address: string, query: ListTasksPageQuery) =>
  Effect.gen(function* () {
    const found = yield* projectAt(address)
    const { page, labels, savedFilters } = yield* Effect.all(
      {
        page: listTasks(found.projectId, query),
        labels: projectLabels(found.projectId),
        savedFilters: savedFiltersOf(found.projectId),
      },
      { concurrency: "unbounded" },
    )
    return { projectId: found.projectId, slug: found.slug, page, labels, savedFilters }
  })
