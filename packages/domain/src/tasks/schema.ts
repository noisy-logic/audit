import { Schema } from "effect"
import {
  BoardId,
  ColumnId,
  CommentId,
  EntityId,
  LabelId,
  ProjectId,
  TaskId,
  UserId,
} from "../ids.ts"
import { ResourceRole } from "../roles.ts"
import { ColumnCategory, Label, ProjectSlug } from "../projects/schema.ts"
import { MAX_ENTITY_TAGS, TagPath } from "../tags/schema.ts"

export const Priority = Schema.Literals(["none", "low", "medium", "high", "urgent"])
export type Priority = typeof Priority.Type

/** Rich text stored as Tiptap JSON. */
export const RichDoc = Schema.Record(Schema.String, Schema.Unknown)
export type RichDoc = typeof RichDoc.Type

export const TaskTitle = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(300),
)

export const Estimate = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))

/** The tags a task's tag field sets; its description's `#tags` stay among them (`taskTagsAfter`). */
export const TaskTags = Schema.Array(TagPath).check(Schema.isMaxLength(MAX_ENTITY_TAGS))

export const RelationKind = Schema.Literals(["blocks", "relates", "duplicates"])
export type RelationKind = typeof RelationKind.Type

/** Card data for boards, lists and "my tasks". */
export const TaskCard = Schema.Struct({
  id: TaskId,
  /** The task's number in its project. */
  number: Schema.Int,
  /**
   * Its full name, `engineering#34` (`@audit/domain/projects/refs`). `null`, as is `projectSlug`,
   * for a reader who may see the task or its board but not its project: they name it `#34` in a
   * "Private project" and open it by its id.
   */
  ref: Schema.NullOr(Schema.String),
  projectId: ProjectId,
  projectSlug: Schema.NullOr(ProjectSlug),
  boardId: BoardId,
  columnId: ColumnId,
  columnCategory: ColumnCategory,
  title: Schema.String,
  priority: Priority,
  position: Schema.String,
  assignees: Schema.Array(UserId),
  labels: Schema.Array(LabelId),
  /** Tags: the description's `#tags` and the tag field, one set. */
  tags: Schema.Array(TagPath),
  parentId: Schema.NullOr(TaskId),
  /** The parent's number (`40` of `#40`, on the same board) for a subtask whose parent the caller can see. */
  parentNumber: Schema.NullOr(Schema.Int),
  startAt: Schema.NullOr(Schema.Date),
  dueAt: Schema.NullOr(Schema.Date),
  estimate: Schema.NullOr(Schema.Int),
  completedAt: Schema.NullOr(Schema.Date),
  subtaskCount: Schema.Int,
  subtasksDone: Schema.Int,
  commentCount: Schema.Int,
  version: Schema.Int,
  updatedAt: Schema.Date,
  /** Whether the caller may delete the task: its creator with the editor role, or a manager. */
  canDelete: Schema.Boolean,
})
export type TaskCard = typeof TaskCard.Type

/** Cards per page of a list or board column when the request names no `limit`. */
export const TASK_PAGE_DEFAULT = 50

export const TaskPageLimit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))

export const BoardView = Schema.Struct({
  boardId: BoardId,
  columns: Schema.Array(
    Schema.Struct({
      id: ColumnId,
      name: Schema.String,
      category: ColumnCategory,
      position: Schema.String,
      wipLimit: Schema.NullOr(Schema.Int),
      /** Set when the column is over its WIP limit; a warning, never a block. */
      overWipLimit: Schema.Boolean,
      /** Visible cards in the column that match the filter, loaded or not. */
      taskCount: Schema.Int,
      /** The first page of the column, in position order. */
      tasks: Schema.Array(TaskCard),
      /** Pass to the column endpoint to load the next page; `null` when every card is loaded. */
      nextCursor: Schema.NullOr(Schema.String),
    }),
  ),
})
export type BoardView = typeof BoardView.Type

/**
 * A due-date window relative to today: past due, due today, due in the next seven days, late or
 * due in the next seven days (`soon`, what home lists as due); or no due date at all (`none`).
 */
export const DuePreset = Schema.Literals(["overdue", "today", "week", "soon", "none"])
export type DuePreset = typeof DuePreset.Type

/** `YYYY-MM-DD` of `date` in UTC, the calendar day due dates are stored on. */
const utcDay = (date: Date) => date.toISOString().slice(0, 10)

/**
 * Today (`YYYY-MM-DD`) for someone in `timeZone` (their profile's): a due date is the same day
 * for everyone, but whether it is today, late or near depends on where the reader is. An unknown
 * zone counts as UTC.
 */
export const todayIn = (timeZone: string, now: Date = new Date()): string => {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now)
  } catch {
    return utcDay(now)
  }
}

/**
 * The due-date bounds of a preset counted from `today` (`YYYY-MM-DD`, the reader's), as
 * `dueAfter` (inclusive) and `dueBefore` (exclusive) days. `none` has no bounds: it asks for
 * tasks without a due date.
 */
export const dueWindow = (
  preset: DuePreset,
  today: string,
): { readonly dueAfter?: string; readonly dueBefore?: string } => {
  const start = Date.parse(`${today}T00:00:00Z`)
  const day = (offset: number) => utcDay(new Date(start + offset * 86_400_000))
  switch (preset) {
    case "overdue":
      return { dueBefore: day(0) }
    case "today":
      return { dueAfter: day(0), dueBefore: day(1) }
    case "week":
      return { dueAfter: day(0), dueBefore: day(7) }
    case "soon":
      return { dueBefore: day(7) }
    case "none":
      return {}
  }
}

/** One word of a task search: found in the title, or, written as `34` or `#34`, the number. */
export interface SearchWord {
  /** The word as typed, matched case-insensitively inside the title. */
  readonly text: string
  /** The task number the word names, when it is one. */
  readonly number?: number
}

/**
 * The words of a task search (`TaskFilter.text`): a task matches when each of them is in its
 * title or names its number, in any order and anywhere apart.
 */
export const searchWords = (text: string): ReadonlyArray<SearchWord> =>
  text
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => {
      const number = /^#?(\d{1,9})$/.exec(word)?.[1]
      return number === undefined ? { text: word } : { text: word, number: Number(number) }
    })

/** Whether a task of `title` and `number` matches every word of `words` (`searchWords`). */
export const matchesSearchWords = (
  words: ReadonlyArray<SearchWord>,
  title: string,
  number: number,
): boolean => {
  const lower = title.toLowerCase()
  return words.every((word) => word.number === number || lower.includes(word.text.toLowerCase()))
}

/** Filters shared by board, list and saved filters. Empty fields match everything. */
export const TaskFilter = Schema.Struct({
  assigneeId: Schema.optionalKey(UserId),
  labelId: Schema.optionalKey(LabelId),
  /** Tasks carrying this tag or a tag nested under it. `text` may also hold `tag:area/sub`. */
  tag: Schema.optionalKey(TagPath),
  priority: Schema.optionalKey(Priority),
  category: Schema.optionalKey(ColumnCategory),
  /** ISO date strings; `dueBefore` is exclusive and `dueAfter` inclusive. */
  dueAfter: Schema.optionalKey(Schema.String),
  dueBefore: Schema.optionalKey(Schema.String),
  /**
   * A window of due dates counted from the day the filter is read (`dueWindow`), so a saved view
   * of "Next 7 days" means the next seven days whenever it opens. Applies with the bounds above.
   */
  due: Schema.optionalKey(DuePreset),
  /** Words each found in the title, or naming the task's number (`searchWords`). */
  text: Schema.optionalKey(Schema.String),
  /** Tasks where the caller is an assignee or was @mentioned. */
  mentionsMe: Schema.optionalKey(Schema.Boolean),
  /** `true` keeps only completed tasks, `false` only open ones. */
  completed: Schema.optionalKey(Schema.Boolean),
})
export type TaskFilter = typeof TaskFilter.Type

/** `due`: by due date (none last), then the most urgent first: how My tasks orders a column. */
export const TaskSortField = Schema.Literals([
  "position",
  "priority",
  "dueAt",
  "updatedAt",
  "number",
  "due",
])
export const TaskGroupField = Schema.Literals(["none", "column", "assignee", "priority", "label"])

export const ListTasksQuery = Schema.Struct({
  ...TaskFilter.fields,
  sort: Schema.optionalKey(TaskSortField),
  sortDir: Schema.optionalKey(Schema.Literals(["asc", "desc"])),
  groupBy: Schema.optionalKey(TaskGroupField),
})
export type ListTasksQuery = typeof ListTasksQuery.Type

/** A list request: the saved-filter query plus the page to read. */
export const ListTasksPageQuery = Schema.Struct({
  ...ListTasksQuery.fields,
  /** `nextCursor` of the previous page. */
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(TaskPageLimit),
})
export type ListTasksPageQuery = typeof ListTasksPageQuery.Type

/** A board request: the filters plus the size of each column's first page. */
export const BoardViewQuery = Schema.Struct({
  ...ListTasksQuery.fields,
  limit: Schema.optionalKey(TaskPageLimit),
})
export type BoardViewQuery = typeof BoardViewQuery.Type

/** A further page of one board column. */
export const BoardColumnQuery = Schema.Struct({
  ...TaskFilter.fields,
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(TaskPageLimit),
})
export type BoardColumnQuery = typeof BoardColumnQuery.Type

export const BoardColumnPage = Schema.Struct({
  tasks: Schema.Array(TaskCard),
  nextCursor: Schema.NullOr(Schema.String),
})
export type BoardColumnPage = typeof BoardColumnPage.Type

/**
 * One task as a board under filters shows it, for a change made elsewhere: its card, `null` when
 * the caller cannot see it or it does not match, and every column's count under the same filters
 * (a column missing from `counts` has none).
 */
export const BoardCardState = Schema.Struct({
  card: Schema.NullOr(TaskCard),
  counts: Schema.Array(Schema.Struct({ columnId: ColumnId, taskCount: Schema.Int })),
})
export type BoardCardState = typeof BoardCardState.Type

export const TaskGroup = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  tasks: Schema.Array(TaskCard),
})
export type TaskGroup = typeof TaskGroup.Type

/**
 * One page of the sorted list, grouped. A group can continue on the next page: clients merge pages
 * by group `key`, keeping the order in which groups first appear.
 */
export const TaskListResult = Schema.Struct({
  groups: Schema.Array(TaskGroup),
  nextCursor: Schema.NullOr(Schema.String),
  /** Every task matching the list's filters, on this page or not. */
  total: Schema.Int,
})
export type TaskListResult = typeof TaskListResult.Type

// --- Task detail -----------------------------------------------------------

/** A relation to a task the caller can see; relations to other tasks are not listed. */
export const Relation = Schema.Struct({
  kind: RelationKind,
  /** `outgoing`: this task blocks/relates/duplicates the target. */
  direction: Schema.Literals(["outgoing", "incoming"]),
  targetId: EntityId,
  /** The target's number in its project. */
  number: Schema.Int,
  /** The target's project; `null`, as is `ref`, when the reader may not see that project. */
  projectSlug: Schema.NullOr(ProjectSlug),
  /** `engineering#34`. */
  ref: Schema.NullOr(Schema.String),
  title: Schema.String,
})
export type Relation = typeof Relation.Type

export const Comment = Schema.Struct({
  id: CommentId,
  taskId: TaskId,
  authorId: UserId,
  body: RichDoc,
  bodyText: Schema.String,
  anchor: Schema.NullOr(RichDoc),
  parentCommentId: Schema.NullOr(CommentId),
  resolvedAt: Schema.NullOr(Schema.Date),
  editedAt: Schema.NullOr(Schema.Date),
  /**
   * Set when an assistant wrote it for its author: the id of the component that wrote it
   * (`assistant`). Show it with the author, as written by the assistant for them.
   */
  assistedBy: Schema.NullOr(Schema.String),
  createdAt: Schema.Date,
  version: Schema.Int,
})
export type Comment = typeof Comment.Type

/**
 * One thing an activity entry changed, in words the reader may see: names in place of ids (a
 * column, a person, a label, the parent task's title). A value the reader may not see is `null`
 * with `hidden` set; `null` alone is "none" (no due date, no parent).
 */
export const ActivityChange = Schema.Struct({
  field: Schema.Literals([
    "status",
    "title",
    "priority",
    "parent",
    "assignees",
    "labels",
    "tags",
    "startAt",
    "dueAt",
    "estimate",
    "description",
  ]),
  from: Schema.optionalKey(Schema.NullOr(Schema.String)),
  to: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** People, labels or tags added and removed, by name. */
  added: Schema.optionalKey(Schema.Array(Schema.String)),
  removed: Schema.optionalKey(Schema.Array(Schema.String)),
  /** A value was left out because the reader may not see it (a parent task elsewhere). */
  hidden: Schema.optionalKey(Schema.Boolean),
})
export type ActivityChange = typeof ActivityChange.Type

export const ActivityEntry = Schema.Struct({
  id: Schema.String,
  action: Schema.String,
  actorId: Schema.NullOr(UserId),
  createdAt: Schema.Date,
  diff: Schema.NullOr(Schema.Unknown),
  /** Why a component made the change, as the reader may see it. */
  reason: Schema.optionalKey(Schema.String),
  /** What it changed, from what to what; none for entries that say it all (created, deleted). */
  changes: Schema.optionalKey(Schema.Array(ActivityChange)),
})
export type ActivityEntry = typeof ActivityEntry.Type

export const TaskDetail = Schema.Struct({
  ...TaskCard.fields,
  description: Schema.NullOr(RichDoc),
  creatorId: Schema.NullOr(UserId),
  watching: Schema.Boolean,
  watchers: Schema.Array(UserId),
  relations: Schema.Array(Relation),
  comments: Schema.Array(Comment),
  activity: Schema.Array(ActivityEntry),
  /** The caller's effective role on the task's board; drives which controls the UI shows. */
  myRole: ResourceRole,
})
export type TaskDetail = typeof TaskDetail.Type

// --- Task commands ---------------------------------------------------------

export const CreateTaskInput = Schema.Struct({
  title: TaskTitle,
  description: Schema.optionalKey(Schema.NullOr(RichDoc)),
  priority: Schema.optionalKey(Priority),
  /** Defaults to the first column of the board. */
  columnId: Schema.optionalKey(ColumnId),
  startAt: Schema.optionalKey(Schema.NullOr(Schema.Date)),
  dueAt: Schema.optionalKey(Schema.NullOr(Schema.Date)),
  estimate: Schema.optionalKey(Schema.NullOr(Estimate)),
  assignees: Schema.optionalKey(Schema.Array(UserId)),
  labels: Schema.optionalKey(Schema.Array(LabelId)),
  tags: Schema.optionalKey(TaskTags),
  parentId: Schema.optionalKey(Schema.NullOr(TaskId)),
})
export type CreateTaskInput = typeof CreateTaskInput.Type

export const UpdateTaskInput = Schema.Struct({
  title: Schema.optionalKey(TaskTitle),
  description: Schema.optionalKey(Schema.NullOr(RichDoc)),
  priority: Schema.optionalKey(Priority),
  startAt: Schema.optionalKey(Schema.NullOr(Schema.Date)),
  dueAt: Schema.optionalKey(Schema.NullOr(Schema.Date)),
  estimate: Schema.optionalKey(Schema.NullOr(Estimate)),
  assignees: Schema.optionalKey(Schema.Array(UserId)),
  labels: Schema.optionalKey(Schema.Array(LabelId)),
  tags: Schema.optionalKey(TaskTags),
  parentId: Schema.optionalKey(Schema.NullOr(TaskId)),
  /** Optimistic concurrency: rejected with Conflict when the task changed since this version. */
  version: Schema.optionalKey(Schema.Int),
})
export type UpdateTaskInput = typeof UpdateTaskInput.Type

/**
 * `afterTaskId` places the card after that card in the target column; `null` puts it first, and
 * leaving it out puts it last (a client that has not loaded the column's end can still ask).
 */
export const MoveTaskInput = Schema.Struct({
  columnId: ColumnId,
  afterTaskId: Schema.optionalKey(Schema.NullOr(TaskId)),
  version: Schema.optionalKey(Schema.Int),
})
export type MoveTaskInput = typeof MoveTaskInput.Type

export const DeleteTaskInput = Schema.Struct({ version: Schema.optionalKey(Schema.Int) })
export type DeleteTaskInput = typeof DeleteTaskInput.Type

/** Tasks one bulk action takes at most; a selection is made by hand on one board. */
const BulkTaskIds = Schema.Array(TaskId).check(Schema.isMaxLength(500))

export const BulkMoveInput = Schema.Struct({ taskIds: BulkTaskIds, columnId: ColumnId })
export type BulkMoveInput = typeof BulkMoveInput.Type

export const BulkAssignInput = Schema.Struct({
  taskIds: BulkTaskIds,
  add: Schema.Array(UserId).check(Schema.isMaxLength(100)),
  remove: Schema.Array(UserId).check(Schema.isMaxLength(100)),
})
export type BulkAssignInput = typeof BulkAssignInput.Type

export const BulkLabelInput = Schema.Struct({
  taskIds: BulkTaskIds,
  add: Schema.Array(LabelId).check(Schema.isMaxLength(100)),
  remove: Schema.Array(LabelId).check(Schema.isMaxLength(100)),
})
export type BulkLabelInput = typeof BulkLabelInput.Type

export const BulkDeleteInput = Schema.Struct({ taskIds: BulkTaskIds })
export type BulkDeleteInput = typeof BulkDeleteInput.Type

export const LinkInput = Schema.Struct({ targetId: TaskId, kind: RelationKind })
export type LinkInput = typeof LinkInput.Type

// --- Comments --------------------------------------------------------------

export const CreateCommentInput = Schema.Struct({
  body: RichDoc,
  anchor: Schema.optionalKey(Schema.NullOr(RichDoc)),
  parentCommentId: Schema.optionalKey(Schema.NullOr(CommentId)),
})
export type CreateCommentInput = typeof CreateCommentInput.Type

export const UpdateCommentInput = Schema.Struct({
  body: Schema.optionalKey(RichDoc),
  resolved: Schema.optionalKey(Schema.Boolean),
  version: Schema.optionalKey(Schema.Int),
})
export type UpdateCommentInput = typeof UpdateCommentInput.Type

// --- Saved filters ---------------------------------------------------------

export const SavedFilter = Schema.Struct({
  id: EntityId,
  projectId: Schema.NullOr(ProjectId),
  name: Schema.String,
  filter: ListTasksQuery,
})
export type SavedFilter = typeof SavedFilter.Type

/**
 * The board page of a project found by its address: what the page shows first, in one answer, for a
 * page that knows the slug (or an old one) from its address but not yet the project's or the
 * board's id. `slug` is the canonical address, for the page to correct its own. `view` is the
 * project's default board, `null` when it has none.
 */
export const BoardPage = Schema.Struct({
  projectId: ProjectId,
  slug: ProjectSlug,
  view: Schema.NullOr(BoardView),
  labels: Schema.Array(Label),
  savedFilters: Schema.Array(SavedFilter),
})
export type BoardPage = typeof BoardPage.Type

/**
 * The task list page of a project by its address: its first page of tasks, its labels and the
 * caller's saved filters, with the canonical slug, as `BoardPage` is for the board.
 */
export const TaskListPage = Schema.Struct({
  projectId: ProjectId,
  slug: ProjectSlug,
  page: TaskListResult,
  labels: Schema.Array(Label),
  savedFilters: Schema.Array(SavedFilter),
})
export type TaskListPage = typeof TaskListPage.Type

const SavedFilterName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(80),
)

export const CreateSavedFilterInput = Schema.Struct({
  name: SavedFilterName,
  filter: ListTasksQuery,
})
export type CreateSavedFilterInput = typeof CreateSavedFilterInput.Type

/** A saved view under a new name; its filter stays. */
export const RenameSavedFilterInput = Schema.Struct({ name: SavedFilterName })
export type RenameSavedFilterInput = typeof RenameSavedFilterInput.Type

// --- My tasks ------------------------------------------------------------------

/**
 * My tasks' filters: the list's, across every project the caller may see, or in one. Without
 * `assigneeId` it holds everyone's tasks. Tasks in done and canceled columns count only while
 * they changed recently (`RECENT_SETTLED_DAYS`).
 */
export const MyTasksFilter = Schema.Struct({
  ...TaskFilter.fields,
  projectId: Schema.optionalKey(ProjectId),
})
export type MyTasksFilter = typeof MyTasksFilter.Type

/** How long a done or canceled task stays in My tasks after its last change. */
export const RECENT_SETTLED_DAYS = 14

/** My tasks as a board: the filters and the size of each category's first page. */
export const MyTasksQuery = Schema.Struct({
  ...MyTasksFilter.fields,
  limit: Schema.optionalKey(TaskPageLimit),
})
export type MyTasksQuery = typeof MyTasksQuery.Type

/** A further page of one category of My tasks. */
export const MyTasksCategoryQuery = Schema.Struct({
  ...MyTasksFilter.fields,
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(TaskPageLimit),
})
export type MyTasksCategoryQuery = typeof MyTasksCategoryQuery.Type

/** My tasks as a list: the filters, the sort and the page. */
export const MyTasksListQuery = Schema.Struct({
  ...MyTasksFilter.fields,
  sort: Schema.optionalKey(TaskSortField),
  sortDir: Schema.optionalKey(Schema.Literals(["asc", "desc"])),
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(TaskPageLimit),
})
export type MyTasksListQuery = typeof MyTasksListQuery.Type

/** Matching tasks per column category; a category left out has none. */
export const CategoryCounts = Schema.Array(
  Schema.Struct({ category: ColumnCategory, taskCount: Schema.Int }),
)
export type CategoryCounts = typeof CategoryCounts.Type

/**
 * My tasks by column category, each category's first page by due date then priority (`due`),
 * and where a card dropped on a category goes: the first column of that category on each board
 * the matching tasks are on. A board without such a column has no target for that category.
 */
export const MyTasksView = Schema.Struct({
  categories: Schema.Array(
    Schema.Struct({
      category: ColumnCategory,
      taskCount: Schema.Int,
      tasks: Schema.Array(TaskCard),
      nextCursor: Schema.NullOr(Schema.String),
    }),
  ),
  targets: Schema.Array(
    Schema.Struct({ boardId: BoardId, category: ColumnCategory, columnId: ColumnId }),
  ),
})
export type MyTasksView = typeof MyTasksView.Type

/**
 * One task as My tasks under filters shows it, after it changed elsewhere: its card, `null` when
 * the caller cannot see it or it does not match, and every category's count under the filters.
 */
export const MyTaskState = Schema.Struct({
  card: Schema.NullOr(TaskCard),
  counts: CategoryCounts,
})
export type MyTaskState = typeof MyTaskState.Type
