import { Schema } from "effect"
import { BoardId, ColumnId, EntityId, LabelId, ProjectId, UserId } from "../ids.ts"
import { PrincipalType, ResourceRole } from "../roles.ts"
import { isSlug } from "./slug.ts"

/** A project's address as made from its name (`slugify`). */
export const ProjectSlug = Schema.String.check(
  Schema.makeFilter<string>((text) =>
    isSlug(text) ? undefined : "must be a project address as made from its name",
  ),
)
export type ProjectSlug = typeof ProjectSlug.Type

export const ProjectName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(120),
)

export const ProjectVisibility = Schema.Literals(["workspace", "restricted"])
export type ProjectVisibility = typeof ProjectVisibility.Type

/** `deleted` appears only in the admin list; regular lists hide deleted projects. */
export const ProjectStatus = Schema.Literals(["active", "archived", "deleted"])
export type ProjectStatus = typeof ProjectStatus.Type

export const ColumnCategory = Schema.Literals([
  "backlog",
  "todo",
  "in_progress",
  "done",
  "canceled",
])
export type ColumnCategory = typeof ColumnCategory.Type

export const Color = Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))

/** A project as listed in the sidebar and admin console. */
/** How busy a project is, as the project list shows it, counted over the tasks the caller can read. */
export const ProjectActivity = Schema.Struct({
  openTaskCount: Schema.Int,
  /** Open tasks whose due day is before today (UTC). */
  overdueTaskCount: Schema.Int,
  /** The last change to the project or one of its tasks. */
  lastActivityAt: Schema.Date,
})
export type ProjectActivity = typeof ProjectActivity.Type

export const ProjectSummary = Schema.Struct({
  id: ProjectId,
  /** The project's address, `/p/<slug>`; `null` when only metadata is visible. */
  slug: Schema.NullOr(ProjectSlug),
  /** `null` when only metadata is visible: a name can be confidential. */
  name: Schema.NullOr(Schema.String),
  status: ProjectStatus,
  visibility: ProjectVisibility,
  memberRole: ResourceRole,
  /** The caller's effective role on the project; `null` when only metadata is visible. */
  myRole: Schema.NullOr(ResourceRole),
  /** Admins see restricted projects as metadata only: no name, no slug and no boards. */
  metadataOnly: Schema.Boolean,
  defaultBoardId: Schema.NullOr(BoardId),
  leadUserId: Schema.NullOr(UserId),
  /** `null` when only metadata is visible. */
  activity: Schema.NullOr(ProjectActivity),
  version: Schema.Int,
})
export type ProjectSummary = typeof ProjectSummary.Type

/**
 * Where an address leads: the project and its canonical slug, for the browser to correct an address
 * typed in another case, or an old one of a renamed project (followed only for who may see it).
 */
export const ProjectAddress = Schema.Struct({ projectId: ProjectId, slug: ProjectSlug })
export type ProjectAddress = typeof ProjectAddress.Type

export const ProjectDetail = Schema.Struct({
  ...ProjectSummary.fields,
  taskCount: Schema.Int,
  openTaskCount: Schema.Int,
  archivedAt: Schema.NullOr(Schema.Date),
})
export type ProjectDetail = typeof ProjectDetail.Type

export const CreateProjectInput = Schema.Struct({
  name: ProjectName,
  visibility: Schema.optionalKey(ProjectVisibility),
  memberRole: Schema.optionalKey(ResourceRole),
})
export type CreateProjectInput = typeof CreateProjectInput.Type

export const UpdateProjectInput = Schema.Struct({
  name: Schema.optionalKey(ProjectName),
  leadUserId: Schema.optionalKey(Schema.NullOr(UserId)),
  visibility: Schema.optionalKey(ProjectVisibility),
  memberRole: Schema.optionalKey(ResourceRole),
  version: Schema.optionalKey(Schema.Int),
})
export type UpdateProjectInput = typeof UpdateProjectInput.Type

/** Typed confirmation: the caller must send the project's current name to delete it. */
export const DeleteProjectInput = Schema.Struct({ confirm: Schema.String })
export type DeleteProjectInput = typeof DeleteProjectInput.Type

export const PrincipalInput = Schema.Struct({
  principalType: PrincipalType,
  /** A user or team id, or a workspace role name when `principalType` is `role`. */
  principalId: Schema.String,
  role: ResourceRole,
})
export type PrincipalInput = typeof PrincipalInput.Type

export const RevokeAccessInput = Schema.Struct({
  principalType: PrincipalType,
  principalId: Schema.String,
})
export type RevokeAccessInput = typeof RevokeAccessInput.Type

export const SetRestrictedInput = Schema.Struct({ restricted: Schema.Boolean })
export type SetRestrictedInput = typeof SetRestrictedInput.Type

// --- Boards and columns ---------------------------------------------------

export const BoardColumn = Schema.Struct({
  id: ColumnId,
  boardId: BoardId,
  name: Schema.String,
  category: ColumnCategory,
  position: Schema.String,
  wipLimit: Schema.NullOr(Schema.Int),
  /** Number of tasks currently in the column. */
  taskCount: Schema.Int,
})
export type BoardColumn = typeof BoardColumn.Type

export const Board = Schema.Struct({
  id: BoardId,
  projectId: ProjectId,
  name: Schema.String,
  position: Schema.String,
  restricted: Schema.Boolean,
  columns: Schema.Array(BoardColumn),
  version: Schema.Int,
})
export type Board = typeof Board.Type

export const CreateBoardInput = Schema.Struct({ name: ProjectName })
export type CreateBoardInput = typeof CreateBoardInput.Type

export const RenameBoardInput = Schema.Struct({
  name: ProjectName,
  version: Schema.optionalKey(Schema.Int),
})
export type RenameBoardInput = typeof RenameBoardInput.Type

export const SetBoardRestrictedInput = Schema.Struct({ restricted: Schema.Boolean })
export type SetBoardRestrictedInput = typeof SetBoardRestrictedInput.Type

export const CreateColumnInput = Schema.Struct({
  name: ProjectName,
  category: ColumnCategory,
  /** Insert after this column; omitted appends at the end. */
  afterColumnId: Schema.optionalKey(Schema.NullOr(ColumnId)),
  wipLimit: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999 }))),
  ),
})
export type CreateColumnInput = typeof CreateColumnInput.Type

export const UpdateColumnInput = Schema.Struct({
  name: Schema.optionalKey(ProjectName),
  category: Schema.optionalKey(ColumnCategory),
  wipLimit: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999 }))),
  ),
})
export type UpdateColumnInput = typeof UpdateColumnInput.Type

/** Moves a column by placing it after `afterColumnId` (or first when `null`). */
export const MoveColumnInput = Schema.Struct({ afterColumnId: Schema.NullOr(ColumnId) })
export type MoveColumnInput = typeof MoveColumnInput.Type

/** Tasks in a deleted column move to `moveTasksTo`; required when the column is not empty. */
export const DeleteColumnInput = Schema.Struct({
  moveTasksTo: Schema.optionalKey(Schema.NullOr(ColumnId)),
})
export type DeleteColumnInput = typeof DeleteColumnInput.Type

// --- Labels ---------------------------------------------------------------

export const Label = Schema.Struct({
  id: LabelId,
  projectId: ProjectId,
  name: Schema.String,
  color: Color,
})
export type Label = typeof Label.Type

export const CreateLabelInput = Schema.Struct({ name: ProjectName, color: Color })
export type CreateLabelInput = typeof CreateLabelInput.Type

export const UpdateLabelInput = Schema.Struct({
  name: Schema.optionalKey(ProjectName),
  color: Schema.optionalKey(Color),
})
export type UpdateLabelInput = typeof UpdateLabelInput.Type

/** Used by the access list shown in project settings. */
export const AccessEntry = Schema.Struct({
  resourceId: EntityId,
  principalType: PrincipalType,
  principalId: Schema.String,
  /** Display name: user name, team name, or the workspace role label. */
  principalName: Schema.String,
  role: ResourceRole,
})
export type AccessEntry = typeof AccessEntry.Type
