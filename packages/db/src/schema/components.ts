/**
 * Components: installed packages (their bytes too, so backups and every instance have them), the
 * migrations each one ran in its own schema, and the secrets it keeps.
 */
import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  bytea,
  check,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { timestamptz, updatedAt } from "./columns.ts"

const inList = (column: AnyPgColumn, values: ReadonlyArray<string>) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`

export const componentStatuses = ["enabled", "disabled", "failed", "uninstalled"] as const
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

/** `host.secrets`, sealed under the server secret (purpose `component:<id>`). */
export const componentSecrets = pgTable(
  "component_secrets",
  {
    componentId: text("component_id")
      .notNull()
      .references(() => components.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    ciphertext: text("ciphertext").notNull(),
    nonce: text("nonce").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.componentId, t.name] })],
)
