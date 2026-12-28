/**
 * Task persistence ports: `TaskStore` for the write commands and reminders, `TaskReads` for the
 * visibility-filtered task lists, cards and detail views.
 */
import type { Actor } from "@audit/domain/actor"
import type { ResourceRole } from "@audit/domain/roles"
import type {
  BoardId,
  ColumnId,
  CommentId,
  EntityId,
  LabelId,
  ProjectId,
  TaskId,
  UserId,
} from "@audit/domain/ids"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type {
  ActivityEntry,
  Comment,
  Priority,
  RelationKind,
  RichDoc,
  SearchWord,
} from "@audit/domain/tasks/schema"
import { Context, type Effect } from "effect"

export interface TaskRow {
  readonly id: TaskId
  readonly boardId: BoardId
  readonly columnId: ColumnId
  readonly columnCategory: ColumnCategory
  readonly projectId: ProjectId
  /** `null` when the reader may not see the project (`projectSlugFor`). */
  readonly projectSlug: string | null
  readonly number: number
  readonly title: string
  readonly priority: Priority
  readonly position: string
  readonly startAt: Date | null
  readonly dueAt: Date | null
  readonly estimate: number | null
  readonly completedAt: Date | null
  readonly parentId: TaskId | null
  readonly creatorId: UserId | null
  readonly restricted: boolean
  readonly version: number
  readonly updatedAt: Date
}

/** Conditions on live tasks; every set field must hold. */
export interface TaskRowFilter {
  readonly id?: TaskId
  readonly ids?: ReadonlyArray<TaskId>
  readonly boardId?: BoardId
  readonly columnId?: ColumnId
  readonly projectId?: ProjectId
  readonly number?: number
  /** Direct subtasks of this task. */
  readonly parentId?: TaskId
  /** Not completed. */
  readonly open?: true
  /** `true`: completed only; `false`: open only. */
  readonly completed?: boolean
  /** `dueFrom <= dueAt < dueTo`: tasks due in a window of time. */
  readonly dueFrom?: Date
  readonly dueTo?: Date
  /** `updatedFrom <= updatedAt < updatedTo`: tasks changed in a window of time. */
  readonly updatedFrom?: Date
  readonly updatedTo?: Date
  /** `dueAt >= dueAfter` (the `TaskFilter` bound). */
  readonly dueAfter?: Date
  /** `dueAt < dueBefore` (the `TaskFilter` bound). */
  readonly dueBefore?: Date
  readonly assigneeId?: UserId
  readonly labelId?: LabelId
  /** Carrying each of these tags (itself or a tag nested under it). */
  readonly tags?: ReadonlyArray<string>
  readonly priority?: Priority
  readonly category?: ColumnCategory
  /** Without a due date. */
  readonly noDue?: true
  /** In a done or canceled column only when changed since then: settled long ago is left out. */
  readonly settledSince?: Date
  /** Each word a case-insensitive substring of the title, matched literally, or the number. */
  readonly words?: ReadonlyArray<SearchWord>
  /** Assigned to this user, or a comment on the task mentions them. */
  readonly mentioning?: UserId
}

export type TaskSortField = "position" | "priority" | "dueAt" | "updatedAt" | "number" | "due"

/**
 * Where a page ends in the sort order: the sort field's value as text (`null` for a missing due
 * date, and always `null` under the `position` sort), then the position and id tie-breakers.
 */
export interface TaskPageKey {
  readonly value: string | null
  readonly position: string
  readonly id: TaskId
}

export interface TaskPageRequest {
  readonly sort: TaskSortField
  readonly dir: "asc" | "desc"
  /** Rows strictly after this key; the first page when undefined. */
  readonly after: TaskPageKey | undefined
  readonly limit: number
}

export interface TaskPage {
  readonly rows: ReadonlyArray<TaskRow>
  /** Key of the last row when more rows follow; otherwise `null`. */
  readonly next: TaskPageKey | null
}

export interface ColumnTaskCount {
  readonly columnId: ColumnId
  readonly total: number
}

export interface CategoryTaskCount {
  readonly category: ColumnCategory
  readonly total: number
}

/** The first column of a category on a board, where a task moved to that category goes. */
export interface CategoryTarget {
  readonly boardId: BoardId
  readonly category: ColumnCategory
  readonly columnId: ColumnId
}

export interface BoardHeads {
  /** Up to `limit` rows per column, the first by position. */
  readonly rows: ReadonlyArray<TaskRow>
  /** Every matching row per column; columns without one are left out. */
  readonly totals: ReadonlyArray<ColumnTaskCount>
}

export interface TaskAssignee {
  readonly taskId: TaskId
  readonly userId: UserId
}

export interface TaskLabel {
  readonly taskId: TaskId
  readonly labelId: LabelId
}

export interface SubtaskCount {
  readonly parentId: TaskId
  readonly total: number
  readonly done: number
}

export interface CommentCount {
  readonly taskId: TaskId
  readonly count: number
}

export interface NamedRow<Id extends string> {
  readonly id: Id
  readonly name: string
}

export interface BoardColumnRow {
  readonly id: ColumnId
  readonly name: string
  readonly category: ColumnCategory
  readonly position: string
  readonly wipLimit: number | null
}

export interface RelationTarget {
  readonly kind: RelationKind
  readonly targetId: EntityId
  readonly direction: "outgoing" | "incoming"
}

export interface SavedFilterRow {
  readonly id: EntityId
  readonly projectId: ProjectId | null
  readonly name: string
  readonly filter: unknown
}

export interface TaskReadsShape {
  /** Live tasks `viewer` can see matching `filter`, in no particular order. */
  readonly listTasks: (
    viewer: Actor,
    filter: TaskRowFilter,
  ) => Effect.Effect<ReadonlyArray<TaskRow>>
  /**
   * One page of the live tasks `viewer` can see matching `filter`, ordered by `sort` then position
   * (ascending, byte order) then id. A missing due date sorts last ascending and first descending.
   */
  readonly listTaskPage: (
    viewer: Actor,
    filter: TaskRowFilter,
    page: TaskPageRequest,
  ) => Effect.Effect<TaskPage>
  /** The first `limit` visible matching tasks of each column (position, then id) with totals. */
  readonly listBoardHeads: (
    viewer: Actor,
    filter: TaskRowFilter,
    limit: number,
  ) => Effect.Effect<BoardHeads>
  /** Visible matching tasks per column category; categories without one are left out. */
  readonly countByCategory: (
    viewer: Actor,
    filter: TaskRowFilter,
  ) => Effect.Effect<ReadonlyArray<CategoryTaskCount>>
  /**
   * The first column (by position) of each category on every board holding a visible task that
   * matches `filter`.
   */
  readonly listCategoryTargets: (
    viewer: Actor,
    filter: TaskRowFilter,
  ) => Effect.Effect<ReadonlyArray<CategoryTarget>>
  /** The task's description; the caller has already checked the task is visible. */
  readonly findDescription: (taskId: TaskId) => Effect.Effect<RichDoc | null>
  readonly listAssigneesOf: (
    taskIds: ReadonlyArray<TaskId>,
  ) => Effect.Effect<ReadonlyArray<TaskAssignee>>
  /** Labels of these tasks that still exist. */
  readonly listLabelsOf: (taskIds: ReadonlyArray<TaskId>) => Effect.Effect<ReadonlyArray<TaskLabel>>
  /** Live subtasks `viewer` can see, total and completed, per parent. */
  readonly countSubtasks: (
    viewer: Actor,
    parentIds: ReadonlyArray<TaskId>,
  ) => Effect.Effect<ReadonlyArray<SubtaskCount>>
  /** `userId`'s effective role on each of these tasks that they hold one on. */
  readonly rolesOn: (
    userId: UserId,
    taskIds: ReadonlyArray<TaskId>,
  ) => Effect.Effect<ReadonlyMap<TaskId, ResourceRole>>
  /** Live comment counts per task. */
  readonly countComments: (
    taskIds: ReadonlyArray<TaskId>,
  ) => Effect.Effect<ReadonlyArray<CommentCount>>
  readonly listColumnNames: (
    columnIds: ReadonlyArray<ColumnId>,
  ) => Effect.Effect<ReadonlyArray<NamedRow<ColumnId>>>
  readonly listDisplayNames: (
    userIds: ReadonlyArray<UserId>,
  ) => Effect.Effect<ReadonlyArray<NamedRow<UserId>>>
  readonly listLabelNames: (
    labelIds: ReadonlyArray<LabelId>,
  ) => Effect.Effect<ReadonlyArray<NamedRow<LabelId>>>
  /** The board's columns by position. */
  readonly listBoardColumns: (boardId: BoardId) => Effect.Effect<ReadonlyArray<BoardColumnRow>>
  /** Task-to-task relations (blocks, relates, duplicates): outgoing first, then incoming. */
  readonly listRelations: (taskId: TaskId) => Effect.Effect<ReadonlyArray<RelationTarget>>
  readonly listWatchers: (entityId: EntityId) => Effect.Effect<ReadonlyArray<UserId>>
  /** Live comments on the task, oldest first. */
  readonly listComments: (taskId: TaskId) => Effect.Effect<ReadonlyArray<Comment>>
  /**
   * The latest `limit` trail events on the entity, newest first, each with the reason a component
   * gave as stored (`details.reason`), for the reader to read (`readReasons`), and the rest of its
   * details as stored (a move's `from` and `to` columns, `descriptionChanged`).
   */
  readonly listActivity: (
    entityId: EntityId,
    limit: number,
  ) => Effect.Effect<
    ReadonlyArray<
      Omit<ActivityEntry, "reason" | "changes"> & {
        readonly reason: unknown
        readonly details: unknown
      }
    >
  >
  /** The user's saved filters for the project, by name. */
  readonly listSavedFilters: (
    userId: UserId,
    projectId: ProjectId,
  ) => Effect.Effect<ReadonlyArray<SavedFilterRow>>
}

export class TaskReads extends Context.Service<TaskReads, TaskReadsShape>()(
  "@audit/application/TaskReads",
) {}

/** Board state of a task, read after its entity row is locked. */
export interface TaskBoardState {
  readonly boardId: BoardId
  readonly columnId: ColumnId
  readonly number: number
  readonly position: string
  readonly priority: Priority
  readonly completedAt: Date | null
  readonly category: ColumnCategory
}

export interface TaskPosition {
  readonly id: TaskId
  readonly position: string
}

export interface ProjectTaskSeq {
  readonly taskSeq: number
}

export interface NewTask {
  readonly id: TaskId
  readonly boardId: BoardId
  readonly columnId: ColumnId
  readonly projectId: ProjectId
  readonly number: number
  readonly position: string
  readonly priority: Priority
  readonly startAt: Date | null
  readonly dueAt: Date | null
  readonly estimate: number | null
  readonly description: RichDoc | null
  readonly completedAt: Date | null
}

export interface TaskPatch {
  readonly columnId?: ColumnId
  readonly position?: string
  readonly completedAt?: Date | null
  readonly priority?: Priority
  readonly startAt?: Date | null
  readonly estimate?: number | null
  readonly description?: RichDoc | null
  readonly dueAt?: Date | null
  readonly dueNotifiedAt?: Date | null
  readonly overdueNotifiedAt?: Date | null
}

export interface NewRelation {
  readonly sourceId: TaskId
  readonly targetId: TaskId
  readonly kind: RelationKind
  readonly createdBy: UserId
}

export interface NewComment {
  readonly id: CommentId
  readonly targetId: TaskId
  readonly authorId: UserId
  readonly anchor: RichDoc | null
  readonly body: RichDoc
  readonly bodyText: string
  readonly parentCommentId: CommentId | null
  /** The assistant writing it for its author (`assistedBy`), or `null`. */
  readonly assistedBy: string | null
}

export interface CommentPatch {
  readonly body?: RichDoc
  readonly bodyText?: string
  readonly editedAt?: Date
  readonly resolvedAt?: Date | null
}

export interface CommentTarget {
  readonly taskId: TaskId
  readonly authorId: UserId
}

export interface NewSavedFilter {
  readonly userId: UserId
  readonly projectId: ProjectId | null
  readonly name: string
  readonly filter: Record<string, unknown>
}

export type ReminderKind = "due_soon" | "overdue"

export interface DueTask {
  readonly id: TaskId
  readonly projectId: ProjectId
  readonly title: string
  readonly number: number
  readonly dueAt: Date
}

export interface TaskStoreShape {
  /** Board state of the task; the caller locks the entity first. */
  readonly findBoardState: (taskId: TaskId) => Effect.Effect<TaskBoardState | undefined>
  /** Ids of live tasks whose parent is one of `parentIds`. */
  readonly listLiveChildTaskIds: (
    parentIds: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<EntityId>>
  /** Board of a live task. */
  readonly findLiveTaskBoard: (taskId: TaskId) => Effect.Effect<BoardId | undefined>
  /** Parent of an entity; `null` when it has none or does not exist. */
  readonly findEntityParent: (entityId: EntityId) => Effect.Effect<EntityId | null>
  /** Live tasks in the column by position, without `excludeId`. */
  readonly listColumnPositions: (
    columnId: ColumnId,
    excludeId: TaskId | null,
  ) => Effect.Effect<ReadonlyArray<TaskPosition>>
  readonly findColumn: (
    columnId: ColumnId,
  ) => Effect.Effect<{ readonly category: ColumnCategory; readonly boardId: BoardId } | undefined>
  /**
   * Serializes placements in the column: callers take it before any task row, the order column
   * deletes and rebalances use. Must run inside `Transactions.withTransaction`; takes `FOR UPDATE`
   * on the column row (a missing column takes nothing).
   */
  readonly lockColumn: (columnId: ColumnId) => Effect.Effect<void>
  /** The board's first column by position. */
  readonly findFirstColumnId: (boardId: BoardId) => Effect.Effect<ColumnId | undefined>
  /**
   * The project's task sequence. Must run inside `Transactions.withTransaction`; takes
   * `FOR KEY SHARE` on the project's entity row, then `FOR UPDATE` on the project row: the order
   * `project.update` takes them in, so the two cannot deadlock.
   */
  readonly lockProjectTaskSeq: (projectId: ProjectId) => Effect.Effect<ProjectTaskSeq | undefined>
  readonly updateProjectTaskSeq: (projectId: ProjectId, taskSeq: number) => Effect.Effect<void>
  readonly insertTask: (task: NewTask) => Effect.Effect<void>
  readonly updateTask: (taskId: TaskId, patch: TaskPatch) => Effect.Effect<void>
  readonly listAssignees: (taskId: TaskId) => Effect.Effect<ReadonlyArray<UserId>>
  /** Adds an assignee; a no-op when already assigned. */
  readonly insertAssignee: (taskId: TaskId, userId: UserId) => Effect.Effect<void>
  readonly deleteAssignees: (taskId: TaskId, userIds: ReadonlyArray<UserId>) => Effect.Effect<void>
  readonly listLabels: (taskId: TaskId) => Effect.Effect<ReadonlyArray<LabelId>>
  /** The ids among `labelIds` that belong to the project. */
  readonly listProjectLabelIds: (
    projectId: ProjectId,
    labelIds: ReadonlyArray<LabelId>,
  ) => Effect.Effect<ReadonlyArray<LabelId>>
  /** Adds labels; ones already set are skipped. */
  readonly insertLabels: (taskId: TaskId, labelIds: ReadonlyArray<LabelId>) => Effect.Effect<void>
  readonly deleteLabels: (taskId: TaskId, labelIds: ReadonlyArray<LabelId>) => Effect.Effect<void>
  /** Creator of an entity; `null` when unknown or missing. */
  readonly findCreator: (entityId: EntityId) => Effect.Effect<UserId | null>
  /** Adds a relation; a no-op when it exists. */
  readonly insertRelation: (relation: NewRelation) => Effect.Effect<void>
  readonly deleteRelation: (
    sourceId: TaskId,
    targetId: TaskId,
    kind: RelationKind,
  ) => Effect.Effect<void>
  readonly deleteWatcher: (entityId: EntityId, userId: UserId) => Effect.Effect<void>
  /** A comment, live or deleted. */
  readonly findComment: (commentId: CommentId) => Effect.Effect<Comment | undefined>
  /** Task and author of a live comment. */
  readonly findLiveCommentTarget: (commentId: CommentId) => Effect.Effect<CommentTarget | undefined>
  /** Whether the comment exists on this task. */
  readonly commentOnTask: (commentId: CommentId, taskId: TaskId) => Effect.Effect<boolean>
  readonly insertComment: (comment: NewComment) => Effect.Effect<void>
  readonly updateComment: (commentId: CommentId, patch: CommentPatch) => Effect.Effect<void>
  readonly insertSavedFilter: (filter: NewSavedFilter) => Effect.Effect<SavedFilterRow>
  /** The saved view and whose it is, `undefined` when there is none. */
  readonly findSavedFilter: (
    filterId: EntityId,
  ) => Effect.Effect<(SavedFilterRow & { readonly userId: UserId }) | undefined>
  readonly renameSavedFilter: (filterId: EntityId, name: string) => Effect.Effect<SavedFilterRow>
  readonly deleteSavedFilter: (filterId: EntityId) => Effect.Effect<void>
  /**
   * Open, live tasks to remind about: due within a day and not yet reminded (`due_soon`), or past
   * due and not yet reminded (`overdue`).
   */
  readonly listDueTasks: (kind: ReminderKind, now: Date) => Effect.Effect<ReadonlyArray<DueTask>>
  /** Stamps the reminder marker for `kind`. */
  readonly markReminded: (taskId: TaskId, kind: ReminderKind, at: Date) => Effect.Effect<void>
}

export class TaskStore extends Context.Service<TaskStore, TaskStoreShape>()(
  "@audit/application/TaskStore",
) {}
