import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  date,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { createdAt, entityPk, id, timestamptz } from "./columns.ts"
import { entities, projects } from "./core.ts"

/** Yjs document state. */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
})

export const docVersionKinds = ["auto", "named", "restore"] as const

/**
 * A folder of the docs explorer, as in Obsidian: an item, not a container. Its `entities` row
 * carries its title, its place (`parent_id` = folder, project or space), restriction and grants,
 * which flow down to what is inside along `access_path`. `position` shares one fractional-index
 * key space with the docs and folders beside it.
 */
export const folders = pgTable(
  "folders",
  {
    id: entityPk().references(() => entities.id, { onDelete: "cascade" }),
    position: text("position").notNull(),
    /**
     * Set on a person's private folder (their daily notes folder): only they are granted, and
     * workspace admins reach what is inside only through the recorded admin read.
     */
    personalOwnerId: uuid("personal_owner_id").references(() => user.id),
    /** The "Daily notes" folder of a person or a project. */
    dailyFolder: boolean("daily_folder").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("folders_personal_idx")
      .on(t.personalOwnerId)
      .where(sql`${t.personalOwnerId} is not null`),
    index("folders_daily_idx")
      .on(t.id)
      .where(sql`${t.dailyFolder}`),
  ],
)

/**
 * A doc is an item: its `entities` row carries the tree (`parent_id` = folder, project or space),
 * grants and restriction. `position` orders it among the docs and folders beside it.
 */
export const docs = pgTable(
  "docs",
  {
    id: entityPk().references(() => entities.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    position: text("position").notNull(),
    icon: text("icon"),
    ydoc: bytea("ydoc"),
    content: jsonb("content").$type<Record<string, unknown>>(),
    contentText: text("content_text").notNull().default(""),
    lastEditedBy: uuid("last_edited_by").references(() => user.id),
    lastEditedAt: timestamptz("last_edited_at"),
    reviewEveryDays: integer("review_every_days"),
    ownerUserId: uuid("owner_user_id").references(() => user.id),
    verifiedAt: timestamptz("verified_at"),
    /** When the owner was last told the doc is due for review; cleared by `verify`. */
    reviewNotifiedAt: timestamptz("review_notified_at"),
    /** Other names the doc answers to in the quick switcher and in links (Obsidian `aliases`). */
    aliases: text("aliases")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * Set on a person's private docs (their daily notes): only they are granted, and workspace
     * admins reach them only through the recorded admin read.
     */
    personalOwnerId: uuid("personal_owner_id").references(() => user.id),
    /** The day of a daily note (personal or project); null for other docs. */
    dailyDate: date("daily_date", { mode: "string" }),
    /** Typed properties (Obsidian front matter): key → `{ type, value }`, validated by the app. */
    properties: jsonb("properties").notNull().$type<Record<string, unknown>>().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("docs_personal_daily_idx")
      .on(t.personalOwnerId, t.dailyDate)
      .where(sql`${t.personalOwnerId} is not null`),
    index("docs_project_daily_idx")
      .on(t.projectId, t.dailyDate)
      .where(sql`${t.dailyDate} is not null`),
    index("docs_project_idx").on(t.projectId),
    /** Compaction looks for docs whose stored Yjs state is over a size. */
    index("docs_ydoc_bytes_idx").on(sql`octet_length(${t.ydoc})`),
    /**
     * The review-due job reads only docs with a review interval and an owner. Its due date adds a
     * day interval to a timestamptz, which is not immutable, so the candidates are indexed instead.
     */
    index("docs_review_idx")
      .on(t.reviewEveryDays)
      .where(sql`${t.reviewEveryDays} is not null and ${t.ownerUserId} is not null`),
    check("docs_review_days_check", sql`${t.reviewEveryDays} is null or ${t.reviewEveryDays} > 0`),
  ],
)

/** Point-in-time snapshots of a doc's Yjs state and JSON content. */
export const docVersions = pgTable(
  "doc_versions",
  {
    id: id(),
    docId: uuid("doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    snapshot: bytea("snapshot").notNull(),
    content: jsonb("content").notNull().$type<Record<string, unknown>>(),
    label: text("label"),
    kind: text("kind").notNull().$type<(typeof docVersionKinds)[number]>(),
    createdBy: uuid("created_by").references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("doc_versions_doc_version_uq").on(t.docId, t.version),
    check("doc_versions_kind_check", sql`${t.kind} in ('auto', 'named', 'restore')`),
  ],
)

export const docAnchorKinds = ["heading", "block"] as const

/**
 * The headings and blocks of a doc that a link can point at (`[[Doc#Heading]]`, `[[Doc#^id]]`),
 * kept equal to the doc's content whenever it is stored. `anchor_id` is the block's `id`; `text`
 * is the heading text or a snippet of the block; `position` is its order in the doc.
 */
export const docAnchors = pgTable(
  "doc_anchors",
  {
    docId: uuid("doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    anchorId: text("anchor_id").notNull(),
    kind: text("kind").notNull().$type<(typeof docAnchorKinds)[number]>(),
    text: text("text").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.docId, t.anchorId] }),
    check("doc_anchors_kind_check", sql`${t.kind} in ('heading', 'block')`),
  ],
)

export const vaultImportStatuses = ["queued", "running", "done", "failed"] as const
export const vaultImportPhases = ["queued", "reading", "attachments", "notes", "done"] as const

/**
 * Obsidian vault imports: one row per uploaded `.zip`, read by the import job, which records its
 * progress (`phase`, `done` of `total`) and, at the end, the report or the failure. Only the person
 * who started an import reads it. `zip_key` names the uploaded zip in the blob store until the job
 * has finished with it.
 */
export const vaultImports = pgTable(
  "vault_imports",
  {
    id: id(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id")
      .notNull()
      .references(() => entities.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    zipKey: text("zip_key"),
    status: text("status").notNull().$type<(typeof vaultImportStatuses)[number]>(),
    phase: text("phase").notNull().$type<(typeof vaultImportPhases)[number]>(),
    done: integer("done").notNull().default(0),
    total: integer("total").notNull().default(0),
    /** The folder the vault was imported as. */
    rootFolderId: uuid("root_folder_id").references(() => folders.id, { onDelete: "set null" }),
    report: jsonb("report").$type<Record<string, unknown>>(),
    failure: text("failure"),
    createdAt: createdAt(),
    finishedAt: timestamptz("finished_at"),
  },
  (t) => [
    index("vault_imports_created_by_idx").on(t.createdBy, t.createdAt),
    check(
      "vault_imports_status_check",
      sql`${t.status} in ('queued', 'running', 'done', 'failed')`,
    ),
    check(
      "vault_imports_phase_check",
      sql`${t.phase} in ('queued', 'reading', 'attachments', 'notes', 'done')`,
    ),
  ],
)
