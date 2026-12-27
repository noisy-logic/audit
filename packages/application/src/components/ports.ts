/**
 * Ports for components: the installed packages and their secrets (`ComponentStore`, the app
 * login), each component's own schema (`ComponentSchemas`, the owner login), the bundled packages
 * folder (`ComponentBundles`), and the runtime that loads and runs them (`ComponentRuntime`).
 */
import type { ComponentId, ComponentManifest } from "@audit/domain/components/manifest"
import type {
  ComponentSearchGroup,
  ComponentSource,
  ComponentStatus,
} from "@audit/domain/components/schema"
import type { UserId } from "@audit/domain/ids"
import { Context, type Effect, Schema } from "effect"
import type { Sealed } from "../shared/secrets.ts"

export interface StoredComponent {
  readonly id: ComponentId
  readonly version: string
  readonly name: string
  readonly manifest: ComponentManifest
  /** SHA-256 of the package, hex. */
  readonly sha256: string
  readonly size: number
  readonly status: ComponentStatus
  readonly lastError: string | null
  readonly source: ComponentSource
  readonly installedBy: UserId | null
  readonly installedAt: Date
  readonly updatedAt: Date
}

/** A checked package as it is stored. */
export interface ComponentPackageRow {
  readonly manifest: ComponentManifest
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly source: ComponentSource
  readonly installedBy: UserId | null
}

export interface ComponentSecretRow {
  readonly componentId: ComponentId
  readonly name: string
  readonly sealed: Sealed
}

export interface ComponentStoreShape {
  readonly list: () => Effect.Effect<ReadonlyArray<StoredComponent>>
  readonly find: (id: ComponentId) => Effect.Effect<StoredComponent | undefined>
  /** Like `find`, locking the row until the transaction ends. */
  readonly lock: (id: ComponentId) => Effect.Effect<StoredComponent | undefined>
  /** The package bytes, or `undefined` once uninstalled. */
  readonly readPackage: (id: ComponentId) => Effect.Effect<Uint8Array | undefined>
  /**
   * Stores a package under its id with `status`: a new row, or over an uninstalled one or an older
   * version (an update). Clears the last error.
   */
  readonly savePackage: (row: ComponentPackageRow, status: ComponentStatus) => Effect.Effect<void>
  readonly setStatus: (
    id: ComponentId,
    status: Exclude<ComponentStatus, "uninstalled">,
    lastError: string | null,
  ) => Effect.Effect<void>
  /** Drops the package and marks the component uninstalled; its secrets stay. */
  readonly uninstall: (id: ComponentId) => Effect.Effect<void>
  readonly findSecret: (id: ComponentId, name: string) => Effect.Effect<Sealed | undefined>
  readonly saveSecret: (id: ComponentId, name: string, sealed: Sealed) => Effect.Effect<void>
  readonly deleteSecret: (id: ComponentId, name: string) => Effect.Effect<void>
  /** Every component secret, locked for update: what a secret rotation re-seals. */
  readonly lockSecrets: () => Effect.Effect<ReadonlyArray<ComponentSecretRow>>
}

export class ComponentStore extends Context.Service<ComponentStore, ComponentStoreShape>()(
  "@audit/application/ComponentStore",
) {}

export interface ComponentMigrationFile {
  /** File name, such as `0001_init.sql`; files run in name order. */
  readonly name: string
  readonly sql: string
  /** SHA-256 of `sql`, hex. */
  readonly hash: string
}

export class ComponentMigrationFailed extends Schema.TaggedError<ComponentMigrationFailed>()(
  "ComponentMigrationFailed",
  { message: Schema.String },
) {}

export interface ComponentSchemasShape {
  /**
   * Creates the component's schema if needed and runs the files not yet recorded for it, in one
   * transaction with that schema first on the search path and under an advisory lock on the
   * component, then grants the app role data rights on the schema. A recorded file whose hash
   * differs fails. Any failure rolls the whole run back. Returns the names it ran.
   */
  readonly migrate: (
    id: ComponentId,
    files: ReadonlyArray<ComponentMigrationFile>,
  ) => Effect.Effect<ReadonlyArray<string>, ComponentMigrationFailed>
  /**
   * Drops the schema with everything in it, the entities of its registered types, its
   * notifications and their preferences, its registry rows, and its row, migrations and secrets.
   */
  readonly purge: (id: ComponentId) => Effect.Effect<void>
}

export class ComponentSchemas extends Context.Service<ComponentSchemas, ComponentSchemasShape>()(
  "@audit/application/ComponentSchemas",
) {}

export interface ComponentBundlesShape {
  /** The `*.zip` file names in the bundled components folder; none when it does not exist. */
  readonly list: () => Effect.Effect<ReadonlyArray<string>>
  /** One of them, or `undefined`. */
  readonly open: (file: string) => Effect.Effect<Blob | undefined>
}

export class ComponentBundles extends Context.Service<ComponentBundles, ComponentBundlesShape>()(
  "@audit/application/ComponentBundles",
) {}

export class ComponentActivationFailed extends Schema.TaggedError<ComponentActivationFailed>()(
  "ComponentActivationFailed",
  { message: Schema.String },
) {}

/** What the runtime needs to run a stored component. */
export interface ComponentToRun {
  readonly id: ComponentId
  readonly version: string
  readonly manifest: ComponentManifest
  readonly sha256: string
}

export interface ActiveComponent {
  readonly id: ComponentId
  readonly version: string
  readonly manifest: ComponentManifest
  /** Of its package: names its web files, so an update is never served from a stale cache. */
  readonly sha256: string
}

export interface ComponentRuntimeShape {
  /** The audit version packages' `engines.audit` ranges are checked against. */
  readonly version: string
  /**
   * Runs a component on this instance: unpacks its stored package into the cache (checked against
   * `sha256`), imports its server module and calls `activate`. Fails, leaving nothing running,
   * when any of it throws or takes too long. Activating a component that runs stops it first.
   */
  readonly activate: (component: ComponentToRun) => Effect.Effect<void, ComponentActivationFailed>
  /** Stops a running component: its stop function, routes, jobs and handlers. */
  readonly deactivate: (id: ComponentId) => Effect.Effect<void>
  /**
   * Turns a component's background work off for good (disable, uninstall): removes its schedules
   * and, with `dropJobs`, its waiting jobs. Waiting jobs are otherwise kept for when it returns.
   */
  readonly retire: (id: ComponentId, options: { readonly dropJobs: boolean }) => Effect.Effect<void>
  /** The components running on this instance. */
  readonly active: () => Effect.Effect<ReadonlyArray<ActiveComponent>>
  /** Results from every running component with a search provider, each cut off when slow. */
  readonly search: (input: {
    readonly userId: UserId
    readonly text: string
    readonly limit: number
  }) => Effect.Effect<ReadonlyArray<ComponentSearchGroup>>
}

export class ComponentRuntime extends Context.Service<ComponentRuntime, ComponentRuntimeShape>()(
  "@audit/application/ComponentRuntime",
) {}
