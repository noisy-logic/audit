/**
 * Domain events, published after a command commits. Consumers: realtime fan-out, notifications,
 * search indexing and whatever subscribes on the event bus (components, built-in features). A
 * built-in feature publishes its own changes as a component does (`ComponentRealtime`,
 * `ComponentEmitted`), never as a core event.
 */
import { Schema } from "effect"
import {
  BoardId,
  ChannelId,
  ColumnId,
  DocId,
  EntityId,
  FolderId,
  MessageId,
  NotificationId,
  ProjectId,
  TaskId,
  UserId,
} from "./ids.ts"
import { ColumnCategory, ProjectVisibility } from "./projects/schema.ts"
import { Priority } from "./tasks/schema.ts"

/** Fields every event carries so fan-out can filter by scope and permission. */
const base = {
  /** Entity the event is about; permission checks use it. `null` for workspace-level events. */
  entityId: Schema.NullOr(EntityId),
  projectId: Schema.NullOr(ProjectId),
  actorId: Schema.NullOr(UserId),
  /** New entity version for optimistic concurrency, when the entity has one. */
  version: Schema.NullOr(Schema.Int),
}

export const MembersChanged = Schema.TaggedStruct("MembersChanged", {
  ...base,
  userId: UserId,
})
export const InvitesChanged = Schema.TaggedStruct("InvitesChanged", base)
/** `membership_changed` is the only kind that changes anyone's access. */
export const TeamsChanged = Schema.TaggedStruct("TeamsChanged", {
  ...base,
  kind: Schema.Literals(["created", "updated", "membership_changed"]),
})
/**
 * Roles, their permissions or their assignments changed. `userIds`: the people whose rights may
 * have changed, whose sockets close so they re-authorise with their new rights.
 */
export const RolesChanged = Schema.TaggedStruct("RolesChanged", {
  ...base,
  userIds: Schema.Array(UserId),
})
/**
 * Sessions ended at once (a provider switch, a recovery, a revocation): the live connections of
 * `userIds`, or of everyone when null, close and must sign in again. Never sent to clients.
 */
export const SessionsEnded = Schema.TaggedStruct("SessionsEnded", {
  ...base,
  userIds: Schema.NullOr(Schema.Array(UserId)),
})
export const WorkspaceUpdated = Schema.TaggedStruct("WorkspaceUpdated", base)
export const ProfileUpdated = Schema.TaggedStruct("ProfileUpdated", { ...base, userId: UserId })
/**
 * The references pointing at `entityId` changed (added, removed or re-snippeted), so its backlinks
 * did. Sent to `entity:<entityId>` subscribers who may read it; it names neither the source nor the
 * actor, which the reader may not be allowed to see.
 */
export const BacklinksChanged = Schema.TaggedStruct("BacklinksChanged", base)
/**
 * The tags `entityId` (a doc or task) carries changed. Sent to workspace subscribers who may read
 * the entity, so open tag views refresh; it names no tag, which would tell about the entity.
 */
export const TagsChanged = Schema.TaggedStruct("TagsChanged", base)

/** Project lifecycle, access and settings. `entityId` is the project id. */
export const ProjectChanged = Schema.TaggedStruct("ProjectChanged", {
  ...base,
  kind: Schema.Literals([
    "created",
    "updated",
    "archived",
    "unarchived",
    "deleted",
    "restored",
    "access_changed",
  ]),
  visibility: ProjectVisibility,
})

/** Boards, columns and labels. `entityId` is the board id (labels use the project id). */
export const BoardChanged = Schema.TaggedStruct("BoardChanged", {
  ...base,
  kind: Schema.Literals([
    "created",
    "renamed",
    "deleted",
    "restricted",
    "access_changed",
    "column_created",
    "column_updated",
    "column_moved",
    "column_deleted",
    "label_changed",
  ]),
  boardId: Schema.NullOr(BoardId),
  columnId: Schema.NullOr(ColumnId),
})

/**
 * Task lifecycle. `position`, `columnId`, `title` and `priority` are present only when they
 * changed, so clients patch their local card instead of refetching the board.
 */
export const TaskChanged = Schema.TaggedStruct("TaskChanged", {
  ...base,
  kind: Schema.Literals(["created", "updated", "moved", "deleted", "restored"]),
  boardId: Schema.NullOr(BoardId),
  columnId: Schema.optionalKey(Schema.NullOr(ColumnId)),
  columnCategory: Schema.optionalKey(ColumnCategory),
  position: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  priority: Schema.optionalKey(Priority),
  /** The task's number in its project; clients name it with the project's slug. */
  number: Schema.Int,
})

export const CommentChanged = Schema.TaggedStruct("CommentChanged", {
  ...base,
  kind: Schema.Literals(["created", "updated", "deleted"]),
  taskId: TaskId,
})

/**
 * Doc tree, content metadata, versions and doc comments. `docId` is the doc; `entityId` is the doc
 * or the comment for comment kinds. Space docs have a `null` project.
 */
export const DocChanged = Schema.TaggedStruct("DocChanged", {
  ...base,
  kind: Schema.Literals([
    "created",
    "renamed",
    "icon_changed",
    "moved",
    "deleted",
    "restored",
    "restricted",
    "review_changed",
    "verified",
    "access_changed",
    "properties_changed",
    "edited",
    /** A save whose unsafe content was dropped; live sessions take the stored state. */
    "repaired",
    "version_created",
    "version_restored",
    "comment_created",
    "comment_updated",
    "comment_deleted",
  ]),
  docId: DocId,
})

/**
 * A folder of the docs explorer: its place, name, access and lifecycle. Space folders have a
 * `null` project.
 */
export const FolderChanged = Schema.TaggedStruct("FolderChanged", {
  ...base,
  kind: Schema.Literals([
    "created",
    "renamed",
    "moved",
    "deleted",
    "restored",
    "restricted",
    "access_changed",
  ]),
  folderId: FolderId,
})

/** Sent to the recipient's `inbox` scope only. */
export const NotificationChanged = Schema.TaggedStruct("NotificationChanged", {
  ...base,
  userId: UserId,
  notificationId: NotificationId,
  kind: Schema.Literals(["created", "updated", "read", "archived"]),
})

/**
 * Channel lifecycle, membership and settings. `entityId` is the channel id; `channelId` routes the
 * event to `channel:<id>` subscribers.
 */
export const ChannelChanged = Schema.TaggedStruct("ChannelChanged", {
  ...base,
  channelId: ChannelId,
  kind: Schema.Literals([
    "created",
    "updated",
    "archived",
    "unarchived",
    "membership_changed",
    "access_changed",
  ]),
})

/**
 * Messages, threads, reactions and pins. `entityId` is the message id; `channelId` routes the event
 * to `channel:<id>` subscribers, and the server checks the viewer can read the channel.
 */
export const MessageChanged = Schema.TaggedStruct("MessageChanged", {
  ...base,
  channelId: ChannelId,
  messageId: MessageId,
  /** The thread the message replies in, so a timeline patches the root's reply count. */
  threadRootId: Schema.optionalKey(Schema.NullOr(MessageId)),
  kind: Schema.Literals([
    "created",
    "edited",
    "deleted",
    "pinned",
    "unpinned",
    "reaction_changed",
    "thread_reply",
    "purged",
  ]),
})

/** Per-user channel state: read position, mute and thread follows. Sent to `inbox` only. */
export const ReadStateChanged = Schema.TaggedStruct("ReadStateChanged", {
  ...base,
  userId: UserId,
  channelId: ChannelId,
  kind: Schema.Literals(["read", "muted_changed", "thread_followed", "thread_unfollowed"]),
})

/** A person's own preferences (editor settings). Sent to their `inbox` only, so their other tabs refetch `Me`. */
export const PreferencesChanged = Schema.TaggedStruct("PreferencesChanged", {
  ...base,
  userId: UserId,
})

/**
 * A person's saved views of a project: one was saved, renamed or deleted. Saved views are their
 * own, so this goes to their `inbox` only, and their other tabs refetch the list.
 */
export const SavedFiltersChanged = Schema.TaggedStruct("SavedFiltersChanged", {
  ...base,
  userId: UserId,
  kind: Schema.Literals(["created", "renamed", "deleted"]),
})

/**
 * Who a component's realtime push reaches: one person (`userId`, through their `inbox`), everyone
 * who can read an item (`entityId`, through `workspace` and `entity:<id>`), or every member
 * (through `workspace`).
 */
export const ComponentAudience = Schema.Literals(["user", "readers", "workspace"])
export type ComponentAudience = typeof ComponentAudience.Type

/**
 * A component told open tabs that `topic` changed, for its `audience`. `data` is small and carries
 * ids, never private content.
 */
export const ComponentRealtime = Schema.TaggedStruct("ComponentRealtime", {
  ...base,
  audience: ComponentAudience,
  /** The person, for `user`; `null` otherwise. */
  userId: Schema.NullOr(UserId),
  componentId: Schema.String,
  topic: Schema.String,
  data: Schema.Unknown,
})

/**
 * A component published one of its own events (`<componentId>:<name>`) for other components. It
 * reaches no browser: only components subscribed to it.
 */
export const ComponentEmitted = Schema.TaggedStruct("ComponentEmitted", {
  ...base,
  componentId: Schema.String,
  name: Schema.String,
  data: Schema.Record(Schema.String, Schema.Unknown),
})

/**
 * Items whose search text, references and other derived data were rebuilt, and why: `changed`
 * (an edit), `reindex` (a rebuild of the index) or `restored` (back from the bin); or that are
 * gone for good, `purged` (retention emptied them from the bin), so what was derived from them is
 * deleted too. One event gathers a transaction's items. It names no text and reaches no browser:
 * only components holding `content.read_all` subscribe to it, to keep what they derive from item
 * text in step.
 */
export const ItemsIndexed = Schema.TaggedStruct("ItemsIndexed", {
  ...base,
  reason: Schema.Literals(["changed", "reindex", "restored", "purged"]),
  items: Schema.Array(Schema.Struct({ id: EntityId, type: Schema.String })),
})

/** A component was enabled, disabled, updated or removed: clients reload the enabled list. */
export const ComponentsChanged = Schema.TaggedStruct("ComponentsChanged", {
  ...base,
  componentId: Schema.String,
})

export const DomainEvent = Schema.Union([
  MembersChanged,
  InvitesChanged,
  TeamsChanged,
  RolesChanged,
  SessionsEnded,
  WorkspaceUpdated,
  ProfileUpdated,
  BacklinksChanged,
  TagsChanged,
  ProjectChanged,
  BoardChanged,
  TaskChanged,
  CommentChanged,
  NotificationChanged,
  DocChanged,
  FolderChanged,
  ChannelChanged,
  MessageChanged,
  ReadStateChanged,
  PreferencesChanged,
  SavedFiltersChanged,
  ComponentRealtime,
  ComponentEmitted,
  ItemsIndexed,
  ComponentsChanged,
])
export type DomainEvent = typeof DomainEvent.Type
