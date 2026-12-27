/**
 * Components: installed packages (their bytes too, so backups and every instance have them), the
 * migrations each one ran in its own schema, and the secrets it keeps.
 */
import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  bigint,
  boolean,
  bytea,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { projects } from "./core.ts"
import { timestamptz, updatedAt } from "./columns.ts"

const inList = (column: AnyPgColumn, values: ReadonlyArray<string>) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`

export const componentStatuses = [
  "enabled",
  "disabled",
  "failed",
  "blocked",
  "uninstalled",
] as const
export const componentSources = ["bundled", "upload"] as const

/**
 * One row per component id. An uninstalled component keeps its row without a package, so its
 * schema and secrets can be purged, or found again by a later install.
 */
export const components = pgTable(
  "components",
  {
    id: text("id").primaryKey(),
    version: text("version").notNull(),
    name: text("name").notNull(),
    manifest: jsonb("manifest").notNull().$type<Record<string, unknown>>(),
    /** The package zip; `null` once uninstalled. */
    package: bytea("package"),
    /** SHA-256 of `package`, hex: the cache folder's name and its integrity check. */
    sha256: text("sha256").notNull(),
    size: integer("size").notNull(),
    status: text("status").notNull().$type<(typeof componentStatuses)[number]>(),
    lastError: text("last_error"),
    source: text("source").notNull().$type<(typeof componentSources)[number]>(),
    installedBy: uuid("installed_by").references(() => user.id, { onDelete: "set null" }),
    installedAt: timestamptz("installed_at").notNull().defaultNow(),
    /**
     * When it took over a built-in feature's data (`adoptBundledComponents`): only then do the
     * feature's item types and notification kinds, registered under its id, count as its own.
     */
    adoptedAt: timestamptz("adopted_at"),
    /**
     * False from the adoption's commit until its `component.adopted` audit entry is written, in one
     * transaction with that entry: a crash between the two leaves it for the next start.
     */
    adoptionRecorded: boolean("adoption_recorded").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("components_status_check", inList(t.status, componentStatuses)),
    check("components_source_check", inList(t.source, componentSources)),
    check("components_package_check", sql`(${t.status} = 'uninstalled') = (${t.package} is null)`),
  ],
)

/** Each migration file a component ran, once, with the hash of what ran. */
export const componentMigrations = pgTable(
  "component_migrations",
  {
    componentId: text("component_id")
      .notNull()
      .references(() => components.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    hash: text("hash").notNull(),
    appliedAt: timestamptz("applied_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.componentId, t.name] })],
)

/**
 * `host.secrets` and `host.secrets.forUser`, sealed under the server secret: the component's own
 * (`user_id` null, purpose `component:<id>`) and each person's (purpose
 * `component:<id>:user:<user id>`, so one person's value never opens as another's). Secret
 * settings are kept here too, under names a component cannot write itself (`@setting:…`).
 */
export const componentSecrets = pgTable(
  "component_secrets",
  {
    componentId: text("component_id")
      .notNull()
      .references(() => components.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(),
    nonce: text("nonce").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("component_secrets_name_key").on(t.componentId, t.userId, t.name).nullsNotDistinct(),
    index("component_secrets_user_idx").on(t.userId),
  ],
)

export const componentSettingScopes = ["workspace", "user", "project"] as const

/**
 * Values of the settings forms a component declares, one row per field that is set: the
 * workspace's, a person's (`user_id`) or a project's (`project_id`). Secret fields are not here
 * but sealed in `component_secrets`.
 */
export const componentSettings = pgTable(
  "component_settings",
  {
    componentId: text("component_id")
      .notNull()
      .references(() => components.id, { onDelete: "cascade" }),
    scope: text("scope").notNull().$type<(typeof componentSettingScopes)[number]>(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("component_settings_key")
      .on(t.componentId, t.scope, t.userId, t.projectId, t.key)
      .nullsNotDistinct(),
    index("component_settings_user_idx").on(t.userId),
    check("component_settings_scope_check", inList(t.scope, componentSettingScopes)),
    check(
      "component_settings_owner_check",
      sql`(${t.scope} = 'user') = (${t.userId} is not null) and (${t.scope} = 'project') = (${t.projectId} is not null)`,
    ),
  ],
)

/**
 * A person's lasting consent that a component acts for them where they are not present (its jobs):
 * stored, listed to them, revocable, and rechecked each time it is used. Deleting the person or
 * purging the component removes it.
 */
export const componentDelegations = pgTable(
  "component_delegations",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`uuidv7()`),
    componentId: text("component_id")
      .notNull()
      .references(() => components.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** What the component said it needs it for, shown to the person. */
    purpose: text("purpose").notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    revokedAt: timestamptz("revoked_at"),
  },
  (t) => [
    index("component_delegations_user_idx").on(t.userId),
    index("component_delegations_component_idx").on(t.componentId),
    check("component_delegations_purpose_check", sql`length(${t.purpose}) between 1 and 200`),
  ],
)

/**
 * Durable events waiting for one subscribing component: written in the transaction of the change
 * that made the event, deleted once the component handled it. Events about one item reach a
 * component in `seq` order: one is not handed out while an earlier one for the same item waits.
 * A delivery holds a lease it renews while the handler runs, so a crashed instance's delivery is
 * taken over once its lease runs out, and a live one's never is. After its last attempt a row
 * stays, `failed_at` set, until the owner retries it or purges the component.
 */
export const componentEvents = pgTable(
  "component_events",
  {
    seq: bigint("seq", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    /** The same for every subscriber and every attempt. */
    eventId: uuid("event_id").notNull(),
    componentId: text("component_id")
      .notNull()
      .references(() => components.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    /** The item the event is about, which orders it; `null` for none. */
    itemId: uuid("item_id"),
    event: jsonb("event").notNull().$type<Record<string, unknown>>(),
    attempts: integer("attempts").notNull().default(0),
    nextAt: timestamptz("next_at").notNull().defaultNow(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamptz("lease_until"),
    lastError: text("last_error"),
    failedAt: timestamptz("failed_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    unique("component_events_event_component_key").on(t.eventId, t.componentId),
    index("component_events_item_idx").on(t.componentId, t.itemId, t.seq),
  ],
)
