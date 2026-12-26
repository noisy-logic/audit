/** Lifecycle of people in the workspace: ownership handover, removal and personal data export. */
import { Schema } from "effect"
import { UserId } from "../ids.ts"
import { WorkspaceRole } from "../roles.ts"

export const TransferOwnershipInput = Schema.Struct({ userId: UserId })
export type TransferOwnershipInput = typeof TransferOwnershipInput.Type

/**
 * Everything the signed-in person can see about themselves. Shared content is limited to what they
 * can currently see; trail entries omit `diff` and `details`, which can name other people. Built-in
 * features add their own top-level sections (`PersonalData.export`), as plain JSON.
 */
const PersonalExportCore = Schema.Struct({
  exportedAt: Schema.Date,
  profile: Schema.Struct({
    userId: UserId,
    email: Schema.String,
    name: Schema.String,
    displayName: Schema.String,
    title: Schema.NullOr(Schema.String),
    timezone: Schema.String,
    locale: Schema.NullOr(Schema.String),
    role: WorkspaceRole,
    createdAt: Schema.Date,
    joinedAt: Schema.Date,
  }),
  notificationPrefs: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      channel: Schema.String,
      enabled: Schema.Boolean,
    }),
  ),
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      /** `engineering#34`; `null` when the person may see the task but not its project. */
      ref: Schema.NullOr(Schema.String),
      title: Schema.String,
      createdByMe: Schema.Boolean,
      assignedToMe: Schema.Boolean,
      createdAt: Schema.Date,
    }),
  ),
  comments: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      targetId: Schema.String,
      bodyText: Schema.String,
      createdAt: Schema.Date,
      editedAt: Schema.NullOr(Schema.Date),
      /** The assistant that wrote it for them, or `null`. */
      assistedBy: Schema.NullOr(Schema.String),
    }),
  ),
  messages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      channelId: Schema.String,
      bodyText: Schema.String,
      createdAt: Schema.Date,
      editedAt: Schema.NullOr(Schema.Date),
      /** The assistant that wrote it for them, or `null`. */
      assistedBy: Schema.NullOr(Schema.String),
    }),
  ),
  docs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      contentText: Schema.String,
      createdAt: Schema.Date,
    }),
  ),
  /** Metadata of the files the person uploaded; the bytes stay in the workspace. */
  files: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      mime: Schema.String,
      size: Schema.Number,
      createdAt: Schema.Date,
    }),
  ),
  trail: Schema.Array(
    Schema.Struct({
      at: Schema.Date,
      action: Schema.String,
      entityType: Schema.NullOr(Schema.String),
      entityId: Schema.NullOr(Schema.String),
    }),
  ),
  /** What components keep for the person: secret names (never values), settings and rows. */
  components: Schema.Array(
    Schema.Struct({
      componentId: Schema.String,
      secrets: Schema.Array(Schema.String),
      settings: Schema.Record(Schema.String, Schema.Unknown),
      tables: Schema.Record(
        Schema.String,
        Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      ),
    }),
  ),
})

const coreKeys = new Set(Object.keys(PersonalExportCore.fields))

/** A feature's section: any key core does not use, its value plain JSON. */
const SectionKey = Schema.String.check(
  Schema.makeFilter<string>((key) => (coreKeys.has(key) ? "is one of core's sections" : undefined)),
)

export const PersonalExport = Schema.StructWithRest(PersonalExportCore, [
  Schema.Record(SectionKey, Schema.Unknown),
])
export type PersonalExport = typeof PersonalExport.Type
