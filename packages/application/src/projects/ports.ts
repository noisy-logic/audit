/**
 * Persistence ports of the projects context: projects, their access grants, boards, columns and
 * labels. `ProjectReads` serves the read models shared by commands and queries; `ProjectStore`
 * holds the writes and the reads only commands need.
 */
import type { Actor } from "@audit/domain/actor"
import type {
  BoardId,
  ColumnId,
  EntityId,
  LabelId,
  ProjectId,
  TaskId,
  TeamId,
  UserId,
} from "@audit/domain/ids"
import type { ColumnCategory, Label, ProjectVisibility } from "@audit/domain/projects/schema"
import type { ResourceRole, WorkspaceRole } from "@audit/domain/roles"
import type { Priority } from "@audit/domain/tasks/schema"
import { Context, type Effect } from "effect"
import type { UniqueViolation } from "../shared/persistence.ts"

/** A project row with its entity's version and timestamps; `deletedAt` set when soft-deleted. */
export interface ProjectRecord {
  readonly id: ProjectId
  readonly slug: string
  readonly name: string
  readonly leadUserId: UserId | null
  readonly visibility: ProjectVisibility
  readonly memberRole: ResourceRole
  readonly status: "active" | "archived"
  readonly taskSeq: number
  readonly version: number
  readonly updatedAt: Date
  readonly deletedAt: Date | null
}

export interface ProjectTaskActivity {
  readonly projectId: ProjectId
  readonly openTaskCount: number
  readonly overdueTaskCount: number
  readonly lastChangedAt: Date
}

export interface ProjectTaskCounts {
  readonly taskCount: number
  readonly openTaskCount: number
}

/** A board row with its entity's flags; `deletedAt` set when soft-deleted. */
export interface BoardRecord {
  readonly id: BoardId
  readonly projectId: ProjectId
  readonly name: string
  readonly position: string
  readonly restricted: boolean
  readonly version: number
  readonly deletedAt: Date | null
}

export interface ColumnRecord {
  readonly id: ColumnId
  readonly boardId: BoardId
  readonly name: string
  readonly category: ColumnCategory
  readonly position: string
  readonly wipLimit: number | null
}

export interface ColumnPosition {
  readonly id: ColumnId
  readonly position: string
}

export interface ColumnTaskCount {
  readonly columnId: ColumnId
  readonly count: number
}

/** A role the user holds on an entity. */
export interface EntityRole {
  readonly entityId: EntityId
  readonly role: ResourceRole
}

export interface ProjectDefaultBoard {
  readonly projectId: ProjectId
  readonly boardId: BoardId
}

/** An explicit grant on a container, as stored. */
export interface AccessGrant {
  readonly resourceId: EntityId
  readonly principalType: "user" | "team" | "role"
  readonly principalId: string | null
  readonly principalRole: WorkspaceRole | null
  readonly role: ResourceRole
}

/** Display names of grant principals, keyed by user id and team id. */
export interface PrincipalNames {
  readonly users: ReadonlyMap<string, string>
  readonly teams: ReadonlyMap<string, string>
}

/** Which grant a principal holds: a user or team by id, or a workspace role. */
export interface PrincipalMatch {
  readonly principalType: "user" | "team" | "role"
  readonly principalId: string | null
  readonly principalRole: WorkspaceRole | null
}

export interface NewAccessGrant extends PrincipalMatch {
  readonly resourceId: EntityId
  readonly role: ResourceRole
  readonly grantedBy?: UserId
}

export interface NewProject {
  readonly id: ProjectId
  readonly slug: string
  readonly name: string
  readonly leadUserId: UserId
  readonly visibility: ProjectVisibility
  readonly memberRole: ResourceRole
}

export interface ProjectChanges {
  readonly name: string
  readonly leadUserId: UserId | null
  readonly visibility: ProjectVisibility
  readonly memberRole: ResourceRole
}

export interface NewProjectTeam {
  readonly id: TeamId
  readonly projectId: ProjectId
  readonly name: string
  readonly slug: string
}

export interface NewBoard {
  readonly id: BoardId
  readonly projectId: ProjectId
  readonly name: string
  readonly position: string
}

export interface NewColumn {
  readonly boardId: BoardId
  readonly name: string
  readonly category: ColumnCategory
  readonly position: string
  readonly wipLimit?: number | null
}

export interface ColumnChanges {
  readonly name: string
  readonly category: ColumnCategory
  readonly wipLimit: number | null
}

export interface ColumnTask {
  readonly id: TaskId
  readonly number: number
  readonly priority: Priority
  readonly position: string
  readonly completedAt: Date | null
}

export interface TaskPlacement {
  readonly columnId: ColumnId
  readonly position: string
  readonly completedAt: Date | null
}

export interface BoardTask {
  readonly id: TaskId
  readonly columnId: ColumnId
}

export interface NewLabel {
  readonly projectId: ProjectId
  readonly name: string
  readonly color: string
}

export interface LabelChanges {
  readonly name: string
  readonly color: string
}

/**
 * A name a text gives a project, and maybe a task in it: `engineering` of `engineering/Onboarding`,
 * `engineering#34`, or `#34` inside the project `projectId`.
 */
export interface ProjectRefQuery {
  /** A canonical slug (`readSlug`), or `null` with `projectId`. */
  readonly slug: string | null
  readonly projectId: ProjectId | null
  readonly number: number | null
}

/** A project a `ProjectRefQuery` named that its viewer holds a role on, and its task if visible. */
export interface ProjectRefHit {
  /** The query's index. */
  readonly at: number
  readonly projectId: ProjectId
  readonly slug: string
  readonly taskId: TaskId | null
  readonly taskTitle: string | null
}

export interface ProjectReadsShape {
  /**
   * The live project at `slug`, as its current slug or else as one of its aliases (`alias` true),
   * whoever may see it; the caller checks that.
   */
  readonly findProjectBySlug: (
    slug: string,
  ) => Effect.Effect<{ readonly projectId: ProjectId; readonly alias: boolean } | undefined>
  /**
   * What each query names among the live projects `viewer` holds a role on, by slug or alias (a
   * project they may only know exists answers like none), with the live task of that number
   * when they may see it. One query, whatever the answer: neither the result nor its time says
   * anything about projects hidden from them.
   */
  readonly findVisibleRefs: (
    viewer: Actor,
    queries: ReadonlyArray<ProjectRefQuery>,
  ) => Effect.Effect<ReadonlyArray<ProjectRefHit>>
  /** These projects, soft-deleted ones included; unknown ids are absent. */
  readonly listProjects: (
    projectIds: ReadonlyArray<ProjectId>,
  ) => Effect.Effect<ReadonlyArray<ProjectRecord>>
  /** The user's effective role on each of these entities; entities they hold none on are absent. */
  readonly listRolesOn: (
    userId: UserId,
    entityIds: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<EntityRole>>
  /**
   * Each project's first live board the viewer can read, in position order; projects without one
   * are absent.
   */
  readonly listDefaultBoardIds: (
    viewer: Actor,
    projectIds: ReadonlyArray<ProjectId>,
  ) => Effect.Effect<ReadonlyArray<ProjectDefaultBoard>>
  /**
   * Per project, over the live tasks the viewer can read: open ones, open ones due before `today`,
   * and the last change to any; projects without such tasks are absent.
   */
  readonly listTaskActivity: (
    viewer: Actor,
    projectIds: ReadonlyArray<ProjectId>,
    today: Date,
  ) => Effect.Effect<ReadonlyArray<ProjectTaskActivity>>
  /** Live tasks of the project the viewer can read, and how many of them are not completed. */
  readonly countTasks: (viewer: Actor, projectId: ProjectId) => Effect.Effect<ProjectTaskCounts>
  /** These boards, soft-deleted ones included; unknown ids are absent. */
  readonly listBoards: (
    boardIds: ReadonlyArray<BoardId>,
  ) => Effect.Effect<ReadonlyArray<BoardRecord>>
  /** The columns of these boards, each board's in position order. */
  readonly listColumnsOf: (
    boardIds: ReadonlyArray<BoardId>,
  ) => Effect.Effect<ReadonlyArray<ColumnRecord>>
  /**
   * Live tasks of these boards the viewer can read, per column; columns without tasks are absent.
   */
  readonly countTasksByColumn: (
    viewer: Actor,
    boardIds: ReadonlyArray<BoardId>,
  ) => Effect.Effect<ReadonlyArray<ColumnTaskCount>>
  /** Live projects the viewer can see, in slug order. */
  readonly listVisibleProjectIds: (viewer: Actor) => Effect.Effect<ReadonlyArray<ProjectId>>
  /** Every project, soft-deleted ones included, in slug order. */
  readonly listProjectIds: () => Effect.Effect<ReadonlyArray<ProjectId>>
  /** Live boards of the project the viewer can read, in position order. */
  readonly listBoardIds: (
    viewer: Actor,
    projectId: ProjectId,
  ) => Effect.Effect<ReadonlyArray<BoardId>>
  /** The project's labels in name order. */
  readonly listLabels: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<Label>>
  /** Explicit grants on a container. */
  readonly listAccessGrants: (resourceId: EntityId) => Effect.Effect<ReadonlyArray<AccessGrant>>
  /** Display names of the given users and teams; unknown ids are absent. */
  readonly listPrincipalNames: (
    userIds: ReadonlyArray<string>,
    teamIds: ReadonlyArray<string>,
  ) => Effect.Effect<PrincipalNames>
}

export class ProjectReads extends Context.Service<ProjectReads, ProjectReadsShape>()(
  "@audit/application/ProjectReads",
) {}

export interface ProjectStoreShape {
  /**
   * Serialises slug choices until the transaction ends, so two projects never pick the same free
   * slug at once.
   */
  readonly lockSlugs: Effect.Effect<void>
  /**
   * Slugs of projects other than `except` (soft-deleted ones included: they can be restored) that
   * start with `head`.
   */
  readonly listSlugsStartingWith: (
    head: string,
    except: ProjectId | null,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly setSlug: (projectId: ProjectId, slug: string) => Effect.Effect<void>
  /** Keeps `slug` leading to the project; an alias that already has it now leads here. */
  readonly upsertAlias: (slug: string, projectId: ProjectId) => Effect.Effect<void>
  readonly deleteAlias: (slug: string) => Effect.Effect<void>
  /** Fails with `UniqueViolation` when the slug is taken. */
  readonly insertProject: (project: NewProject) => Effect.Effect<void, UniqueViolation>
  readonly updateProject: (projectId: ProjectId, changes: ProjectChanges) => Effect.Effect<void>
  readonly updateProjectStatus: (
    projectId: ProjectId,
    status: "active" | "archived",
  ) => Effect.Effect<void>
  readonly updateProjectVisibility: (
    projectId: ProjectId,
    visibility: ProjectVisibility,
  ) => Effect.Effect<void>
  /** Soft-deletes every live entity of the project, stamping `at` and bumping versions. */
  readonly softDeleteProjectEntities: (projectId: ProjectId, at: Date) => Effect.Effect<void>
  /**
   * Restores the project's entities soft-deleted at exactly `deletedAt`, bumping versions, and
   * clears the orphan mark of the project's files that are no longer orphaned.
   */
  readonly restoreProjectEntities: (projectId: ProjectId, deletedAt: Date) => Effect.Effect<void>
  /** The project's own team. */
  /** Fails with `UniqueViolation` when another team already uses the slug. */
  readonly insertProjectTeam: (team: NewProjectTeam) => Effect.Effect<void, UniqueViolation>
  readonly insertTeamLead: (teamId: TeamId, userId: UserId) => Effect.Effect<void>
  readonly insertAccessGrants: (grants: ReadonlyArray<NewAccessGrant>) => Effect.Effect<void>
  /** Deletes the principal's grant on a container. */
  readonly deleteAccessGrant: (
    resourceId: EntityId,
    principal: PrincipalMatch,
  ) => Effect.Effect<void>
  /** Deletes every workspace-role grant on the project. */
  readonly deleteRoleGrants: (projectId: ProjectId) => Effect.Effect<void>
  /** Kind and project of a live team, or `undefined` when there is none. */
  readonly findLiveTeamScope: (
    teamId: TeamId,
  ) => Effect.Effect<
    { readonly kind: "workspace" | "project"; readonly projectId: ProjectId | null } | undefined
  >
  /** Position of the project's last board, soft-deleted ones included. */
  readonly findLastBoardPosition: (projectId: ProjectId) => Effect.Effect<string | undefined>
  readonly insertBoard: (board: NewBoard) => Effect.Effect<void>
  readonly updateBoardName: (boardId: BoardId, name: string) => Effect.Effect<void>
  /** Every board id, soft-deleted ones included. */
  readonly listAllBoardIds: () => Effect.Effect<ReadonlyArray<BoardId>>
  /**
   * Locks what decides the board's positions, for a rebalance: the project's task sequence (task
   * creation), the board, its columns and its live tasks' entity rows (task moves). Must run inside
   * `Transactions.withTransaction`; takes `FOR UPDATE`. Returns the board's project, or `undefined`
   * when the board does not exist.
   */
  readonly lockBoardPositions: (boardId: BoardId) => Effect.Effect<ProjectId | undefined>
  /** The board's column ids and positions in position order. */
  readonly listColumnPositions: (boardId: BoardId) => Effect.Effect<ReadonlyArray<ColumnPosition>>
  readonly findColumn: (columnId: ColumnId) => Effect.Effect<ColumnRecord | undefined>
  /**
   * The column, or `undefined`. Task moves and column deletes lock it before any task row. Must run
   * inside `Transactions.withTransaction`; takes `FOR UPDATE`.
   */
  readonly lockColumn: (columnId: ColumnId) => Effect.Effect<ColumnRecord | undefined>
  readonly insertColumns: (columns: ReadonlyArray<NewColumn>) => Effect.Effect<void>
  /** Inserts one column and returns its id. */
  readonly insertColumn: (column: NewColumn) => Effect.Effect<ColumnId>
  readonly updateColumn: (columnId: ColumnId, changes: ColumnChanges) => Effect.Effect<void>
  /**
   * Completion of every task in the column: `null` clears `completedAt`; a date stamps the tasks
   * that have none and keeps the others' time.
   */
  readonly setColumnTasksCompletedAt: (
    columnId: ColumnId,
    completedAt: Date | null,
  ) => Effect.Effect<void>
  readonly updateColumnPosition: (columnId: ColumnId, position: string) => Effect.Effect<void>
  /**
   * Gives every column of the board its new position. A column's new key may still be held by
   * another column, so all of them first move to keys no real position uses; the board's unique
   * position index never sees two equal keys midway.
   */
  readonly rewriteColumnPositions: (
    boardId: BoardId,
    columns: ReadonlyArray<ColumnPosition>,
  ) => Effect.Effect<void>
  readonly deleteColumn: (columnId: ColumnId) => Effect.Effect<void>
  /**
   * Moves every task row still in `from` to `to`, keeping positions. Used for the soft-deleted
   * tasks of a column being deleted, so its delete does not cascade into their rows.
   */
  readonly moveColumnTaskRows: (from: ColumnId, to: ColumnId) => Effect.Effect<void>
  /**
   * Hard-deletes the column's soft-deleted tasks with their soft-deleted subtasks and comments.
   * Files below them are detached (`parent_id` cleared) and stay soft-deleted, for the orphan
   * cleanup. Returns the purged entity counts by type.
   */
  readonly purgeDeletedColumnTasks: (
    columnId: ColumnId,
  ) => Effect.Effect<Readonly<Record<string, number>>>
  /** Live tasks in the column in position order. */
  readonly listColumnTasks: (columnId: ColumnId) => Effect.Effect<ReadonlyArray<ColumnTask>>
  /** Position of the column's last task, soft-deleted ones included. */
  readonly findLastTaskPosition: (columnId: ColumnId) => Effect.Effect<string | undefined>
  readonly updateTaskPlacement: (taskId: TaskId, placement: TaskPlacement) => Effect.Effect<void>
  /** Live tasks of the board ordered by column id, then position. */
  readonly listBoardTasks: (boardId: BoardId) => Effect.Effect<ReadonlyArray<BoardTask>>
  readonly updateTaskPosition: (taskId: TaskId, position: string) => Effect.Effect<void>
  readonly findLabel: (labelId: LabelId) => Effect.Effect<Label | undefined>
  /** Fails with `UniqueViolation` when the project already has a label with this name. */
  readonly insertLabel: (label: NewLabel) => Effect.Effect<LabelId, UniqueViolation>
  /** Fails with `UniqueViolation` when the project already has a label with the new name. */
  readonly updateLabel: (
    labelId: LabelId,
    changes: LabelChanges,
  ) => Effect.Effect<void, UniqueViolation>
  readonly deleteLabel: (labelId: LabelId) => Effect.Effect<void>
}

export class ProjectStore extends Context.Service<ProjectStore, ProjectStoreShape>()(
  "@audit/application/ProjectStore",
) {}
