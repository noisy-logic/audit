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
import type { EntityId, ProjectId, UserId } from "@audit/domain/ids"
import type { ResourceRole } from "@audit/domain/roles"
import { Context, type Effect, type Option, Schema } from "effect"
import type { Sealed } from "../shared/secrets.ts"

/**
 * Whose a component secret is: the component's own (`userId` null) or one person's. The name is
 * the component's, or `@setting:…` for a secret setting the host keeps for it.
 */
export interface SecretSlot {
  readonly componentId: ComponentId
  readonly userId: UserId | null
  readonly name: string
}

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
  /** When it was taken over from a built-in feature at an upgrade; `null` when the owner installed it. */
  readonly adoptedAt: Date | null
}

/** A checked package as it is stored. */
export interface ComponentPackageRow {
  readonly manifest: ComponentManifest
  readonly bytes: Uint8Array
  readonly sha256: string
  readonly source: ComponentSource
  readonly installedBy: UserId | null
}

export interface ComponentSecretRow extends SecretSlot {
  readonly sealed: Sealed
}

/** Whose settings: the workspace's, one person's or one project's. */
export type SettingsOwner =
  | { readonly scope: "workspace" }
  | { readonly scope: "user"; readonly userId: UserId }
  | { readonly scope: "project"; readonly projectId: ProjectId }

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
  /**
   * Marks the adoption of `id` as recorded and answers its version and hash, when it was not yet;
   * run it in the transaction that writes the `component.adopted` audit entry.
   */
  readonly takeUnrecordedAdoption: (
    id: ComponentId,
  ) => Effect.Effect<{ readonly version: string; readonly sha256: string } | undefined>
  readonly findSecret: (slot: SecretSlot) => Effect.Effect<Sealed | undefined>
  readonly saveSecret: (slot: SecretSlot, sealed: Sealed) => Effect.Effect<void>
  readonly deleteSecret: (slot: SecretSlot) => Effect.Effect<void>
  /** Every component secret, people's too, locked for update: what a secret rotation re-seals. */
  readonly lockSecrets: () => Effect.Effect<ReadonlyArray<ComponentSecretRow>>
  /** The stored (non-secret) settings values of one form, by key. */
  readonly readSettings: (
    id: ComponentId,
    owner: SettingsOwner,
  ) => Effect.Effect<Readonly<Record<string, unknown>>>
  /** Stores values by key; `null` removes the key's row, so its default applies again. */
  readonly writeSettings: (
    id: ComponentId,
    owner: SettingsOwner,
    values: Readonly<Record<string, unknown>>,
    updatedBy: UserId | null,
  ) => Effect.Effect<void>
  /**
   * What every component keeps for a person in core's tables (their secrets, their settings and
   * their delegations), deleted with them. Returns how many secrets went.
   */
  readonly erasePerson: (userId: UserId) => Effect.Effect<number>
  /** Which components keep secrets or settings for a person, for their export. */
  readonly personSummary: (userId: UserId) => Effect.Effect<
    ReadonlyArray<{
      readonly componentId: ComponentId
      readonly secrets: ReadonlyArray<string>
      readonly settings: Readonly<Record<string, unknown>>
    }>
  >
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
   * Drops the schema with everything in it (unless `keepSchema`), the entities of the types it
   * owns, its notifications and their preferences, its registry rows, and its row, migrations and
   * secrets. It owns the types and kinds named `<id>:…`, and those of the built-in feature
   * registered under its id when it is the image's own package (`bundled`), adopted or not.
   */
  readonly purge: (
    id: ComponentId,
    options: { readonly keepSchema: boolean },
  ) => Effect.Effect<void>
  /**
   * Whether nobody has set up or used the database: no workspace, no person and no package but a
   * bundled one. Waits for a setup or a restore writing those to commit. Its
   * components can then only be those a setup turned on and did not finish.
   */
  readonly untouched: () => Effect.Effect<boolean>
  /**
   * Whether the component's schema exists, and if so whether any of its tables holds a row
   * (`used`), waiting for whoever writes them to commit.
   */
  readonly schemaState: (id: ComponentId) => Effect.Effect<"absent" | "empty" | "used">
  /**
   * Runs `work` holding the setup's lock, which one setup holds on every instance sharing the
   * database until it ends or its process dies. With `wait`, it waits for a setup elsewhere to
   * end; without, it gives up at once when another holds it (`None`).
   */
  readonly whileSettingUp: <A, E, R>(
    work: Effect.Effect<A, E, R>,
    options: { readonly wait: boolean },
  ) => Effect.Effect<Option.Option<A>, E, R>
  /**
   * Takes over a built-in feature's data for its bundled component, once: under the core
   * migrations' lock, in one transaction, unless the component already has a row (`Present` when
   * that row is a bundled package's; `Refused` when someone else's package holds the id, which is
   * then left disabled with the reason, `first` the run that marked it). Without the schema the
   * core migration made for it (a fresh install that dropped it, or a purge), there is nothing to
   * take over: `Absent`, and nothing is written. On a database nobody has set up (no workspace),
   * what the core migration made is dropped instead, so a fresh install holds nothing nobody
   * chose (`Released`): only when no person exists, no package but a bundled one was installed,
   * and every table of the schema is empty, each checked under locks that wait for a setup or a
   * restore committing meanwhile; otherwise it is left as it is (`Deferred`, with the reason).
   * Stores the package as the system's (bundled, `enabled` where `enabled` answers true), records the
   * `baseline` files as run with their real hashes (the core migration already made what they
   * make, by moving the feature's tables into the component's schema), runs its later files and
   * grants the app role its schema. `enabled` is a boolean or a query answering one row with a
   * boolean `enabled`, run as the owner after the move. `move`, when the data was moved, runs
   * in the same transaction once the baseline is recorded and before the later files.
   */
  readonly adopt: (
    row: Omit<ComponentPackageRow, "source" | "installedBy">,
    adoption: {
      readonly baseline: ReadonlyArray<string>
      readonly enabled: boolean | string
      readonly files: ReadonlyArray<ComponentMigrationFile>
      readonly move?: ((tx: AdoptionTransaction) => Promise<void>) | undefined
    },
  ) => Effect.Effect<AdoptOutcome, ComponentMigrationFailed>
}

/**
 * What an adoption's own step does in the adoption's transaction, as the owner: what the core
 * migration could not move in SQL.
 */
export interface AdoptionTransaction {
  /** One statement with `$1…` parameters; the rows it answers. */
  readonly query: (
    sql: string,
    params?: ReadonlyArray<unknown>,
  ) => Promise<ReadonlyArray<Record<string, unknown>>>
  /**
   * A value core sealed for the purpose `from`, sealed again for `to`, its plain text never
   * leaving the host; `null` when it does not open with the server secret.
   */
  readonly reseal: (
    sealed: { readonly ciphertext: string; readonly nonce: string },
    from: string,
    to: string,
  ) => Promise<{ readonly ciphertext: string; readonly nonce: string } | null>
}

export type AdoptOutcome =
  | { readonly _tag: "Adopted" }
  | { readonly _tag: "Present" }
  | { readonly _tag: "Absent" }
  | { readonly _tag: "Released" }
  | { readonly _tag: "Deferred"; readonly reason: string }
  | { readonly _tag: "Refused"; readonly reason: string; readonly first: boolean }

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

/** Whether an activation started the component, or left it waiting for a required service. */
export type ActivationOutcome =
  | { readonly _tag: "Running" }
  | { readonly _tag: "Blocked"; readonly message: string }

export interface StartResult {
  readonly id: ComponentId
  readonly outcome: "running" | "blocked" | "failed"
  readonly message: string
}

export interface ComponentRuntimeShape {
  /** The audit version packages' `engines.audit` ranges are checked against. */
  readonly version: string
  /**
   * Runs a component on this instance: unpacks its stored package into the cache (checked against
   * `sha256`), imports its server module, checks the services it requires are running (else it
   * is `Blocked`, and nothing runs), calls `register` and `activate`, checks that what it
   * registered is what its manifest declares, and registers its item types, notification kinds,
   * permissions and roles. Fails, leaving nothing running, when any of it throws or takes too
   * long. Activating a component that runs stops it first.
   */
  readonly activate: (
    component: ComponentToRun,
  ) => Effect.Effect<ActivationOutcome, ComponentActivationFailed>
  /**
   * Starts several components at server start: every one's `register` first, then `activate` in
   * dependency order (providers before those that require them). Never fails; each result says
   * how its component ended.
   */
  readonly startAll: (
    components: ReadonlyArray<ComponentToRun>,
  ) => Effect.Effect<ReadonlyArray<StartResult>>
  /**
   * Runs one of a component's operator commands (`audit component <id> <name>`) in this process,
   * after its `register` and without `activate`.
   */
  readonly runCommand: (
    component: ComponentToRun,
    name: string,
    args: ReadonlyArray<string>,
    print: (line: string) => void,
  ) => Effect.Effect<void, ComponentActivationFailed>
  /**
   * Runs the demo data contributions of `components` (those declaring `seed`) as the workspace's
   * owner, each loaded and registered but not activated; one that fails is logged and skipped.
   */
  readonly seed: (components: ReadonlyArray<ComponentToRun>, ownerId: string) => Effect.Effect<void>
  /** Stops a running component: its stop function, routes, jobs and handlers. */
  readonly deactivate: (id: ComponentId) => Effect.Effect<void>
  /**
   * Turns a component's background work off for good (disable, uninstall): removes its schedules
   * and, with `dropJobs`, its waiting jobs. Waiting jobs are otherwise kept for when it returns.
   */
  readonly retire: (id: ComponentId, options: { readonly dropJobs: boolean }) => Effect.Effect<void>
  /** The components running on this instance. */
  readonly active: () => Effect.Effect<ReadonlyArray<ActiveComponent>>
  /**
   * What each running component that answers it tells the interface of `userId`
   * (`host.http.availability`), by id, each cut off when slow; one that fails or is cut off is
   * left out.
   */
  readonly availability: (userId: UserId) => Effect.Effect<ReadonlyMap<string, unknown>>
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

/** A live item as the component item commands need it. */
export interface ComponentItemRow {
  readonly id: EntityId
  readonly type: string
  /** The component its type belongs to; `null` for core's types. */
  readonly componentId: string | null
  readonly title: string
  readonly parentId: EntityId | null
  readonly projectId: ProjectId | null
  readonly restricted: boolean
  readonly container: boolean
  readonly version: number
}

/** One of a component's own items as it reads them back (`host.items.details`). */
export interface ComponentItemDetails {
  readonly id: EntityId
  readonly type: string
  readonly title: string
  readonly parentId: EntityId | null
  readonly projectId: ProjectId | null
  readonly restricted: boolean
  readonly version: number
  readonly createdBy: UserId | null
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly deleted: boolean
}

export type ItemPrincipal = { readonly userId: UserId } | { readonly teamId: string }

export interface ItemReferenceRow {
  readonly sourceId: EntityId
  readonly targetId: EntityId | null
  readonly targetKey: string | null
  readonly kind: string
}

/** A live item as a person may see it, as `listItems` and `describeItems` read it. */
export interface ListedItemRow {
  readonly id: EntityId
  readonly type: string
  readonly title: string
  readonly parentId: EntityId | null
  readonly projectId: ProjectId | null
  readonly updatedAt: Date
}

/** Which live items `listItems` reads: those matching every condition given. */
export interface ItemListQuery {
  readonly types: ReadonlyArray<string>
  readonly projectId: ProjectId | null
  /** Under this item, at any depth. */
  readonly under: EntityId | null
  /** Carrying this tag or one under it. */
  readonly tag: string | null
  readonly updatedFrom: Date | null
  readonly updatedTo: Date | null
  /** After this item of the order (most recently changed first, then by id). */
  readonly after: { readonly updatedAt: Date; readonly id: EntityId } | null
  readonly limit: number
}

/** A reference between two live items, as `referencePage` reads it. */
export interface ItemLinkRow {
  readonly sourceId: EntityId
  readonly targetId: EntityId
  readonly kind: string
}

export interface ComponentDelegationRow {
  readonly id: string
  readonly componentId: ComponentId
  readonly userId: UserId
  readonly purpose: string
  readonly createdAt: Date
  readonly revokedAt: Date | null
}

/**
 * What components reach of core's data beyond the commands: items by id and their grants, bulk
 * reads filtered by a viewer (references, tags, files), the readable-items condition for their own
 * SQL, and their delegations.
 */
export interface ItemTextRow {
  readonly id: EntityId
  readonly type: string
  readonly title: string
  readonly text: string
  readonly parentId: EntityId | null
  readonly projectId: ProjectId | null
  readonly restricted: boolean
  readonly deleted: boolean
  readonly replies: ReadonlyArray<{ readonly id: EntityId; readonly text: string }>
  /** A doc's stored JSON content, which `itemTexts` cuts into sections; null for anything else. */
  readonly docContent: unknown
}

export interface ComponentDataShape {
  /** A live item with its registry flags, or `undefined`; `lock` takes a row lock. */
  readonly findItem: (
    id: EntityId,
    options: { readonly lock: boolean },
  ) => Effect.Effect<ComponentItemRow | undefined>
  /**
   * The registered type `componentId` stores its item type `name` as (`<id>:<name>` or a bare
   * `<name>` it owns), with whether it is a container; `undefined` when it has none of that name.
   */
  readonly ownItemType: (
    componentId: string,
    name: string,
  ) => Effect.Effect<{ readonly type: string; readonly container: boolean } | undefined>
  /**
   * Live items of components that a person started outside any project for themselves (a personal
   * calendar): no parent, no project, created by them and shared with no team. They go when the
   * person is deleted, as their private docs do.
   */
  readonly personalContainers: (userId: UserId) => Effect.Effect<ReadonlyArray<EntityId>>
  /** `componentId`'s live items of `type` whose lowercased title is one of `titles`. */
  readonly titledItems: (
    componentId: string,
    type: string,
    titles: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<{ readonly id: EntityId; readonly title: string }>>
  /** `componentId`'s own items among `ids`, deleted ones included. */
  readonly itemDetails: (
    componentId: string,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<ComponentItemDetails>>
  readonly setGrant: (
    id: EntityId,
    principal: ItemPrincipal,
    role: ResourceRole,
    grantedBy: UserId | null,
  ) => Effect.Effect<void>
  readonly removeGrant: (id: EntityId, principal: ItemPrincipal) => Effect.Effect<void>
  /**
   * The indexed text of `ids` whoever may read them, private and deleted ones included: for a
   * component holding `content.read_all`. A thread root comes with its live replies.
   */
  readonly itemTexts: (ids: ReadonlyArray<EntityId>) => Effect.Effect<ReadonlyArray<ItemTextRow>>
  /** Live items of searchable types after `after`, by id, at most `limit`. */
  readonly itemScan: (
    after: EntityId | null,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<{ readonly id: EntityId; readonly type: string }>>
  /** Which of `ids` the person may read. */
  readonly readable: (
    userId: UserId,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<EntityId>>
  /** The person's role on each of `ids`; live items only, none where they have no role. */
  readonly rolesOn: (
    userId: UserId,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<{ readonly id: EntityId; readonly role: ResourceRole }>>
  /** Every active person who may read the item. */
  readonly readers: (itemId: EntityId) => Effect.Effect<ReadonlyArray<UserId>>
  /** A project's first public live channel, whoever may read it. */
  readonly projectChannel: (projectId: ProjectId) => Effect.Effect<EntityId | undefined>
  /** A SQL condition, true where the person may read the item whose id is in `column`. */
  readonly readableCondition: (userId: UserId, column: string) => string
  /** References from (`from`) or to (`to`) `ids` whose both ends the person may read. */
  readonly references: (
    userId: UserId,
    ids: ReadonlyArray<EntityId>,
    direction: "from" | "to",
  ) => Effect.Effect<ReadonlyArray<ItemReferenceRow>>
  /** The tags of the items among `ids` the person may read. */
  readonly tags: (
    userId: UserId,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyMap<EntityId, ReadonlyArray<string>>>
  /** Live items the person may read that match `query`, most recently changed first. */
  readonly listItems: (
    userId: UserId,
    query: ItemListQuery,
  ) => Effect.Effect<ReadonlyArray<ListedItemRow>>
  /** The live items among `ids` the person may read. */
  readonly describeItems: (
    userId: UserId,
    ids: ReadonlyArray<EntityId>,
  ) => Effect.Effect<ReadonlyArray<ListedItemRow>>
  /**
   * References between live items from or to any of `ids` (both ends among them when `among`)
   * whose both ends the person may read, once per source, target and kind, in that order after
   * `after`, at most `limit`.
   */
  readonly referencePage: (
    userId: UserId,
    ids: ReadonlyArray<EntityId>,
    among: boolean,
    after: ItemLinkRow | null,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<ItemLinkRow>>
  /** Live items the person may read carrying exactly one of `paths`, most recently changed first. */
  readonly taggedItems: (
    userId: UserId,
    paths: ReadonlyArray<string>,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<{ readonly itemId: EntityId; readonly path: string }>>
  readonly file: (
    userId: UserId,
    fileId: EntityId,
  ) => Effect.Effect<
    | {
        readonly id: EntityId
        readonly name: string
        readonly type: string
        readonly size: number
        readonly itemId: EntityId | null
      }
    | undefined
  >
  readonly saveDelegation: (
    componentId: ComponentId,
    userId: UserId,
    purpose: string,
  ) => Effect.Effect<string>
  readonly findDelegation: (id: string) => Effect.Effect<ComponentDelegationRow | undefined>
  readonly revokeDelegation: (id: string, at: Date) => Effect.Effect<void>
  /** A person's delegations (everyone's with `null`), live and revoked, newest first. */
  readonly listDelegations: (
    userId: UserId | null,
  ) => Effect.Effect<ReadonlyArray<ComponentDelegationRow>>
  /** The delegations given to a component, live and revoked, newest first. */
  readonly listComponentDelegations: (
    componentId: ComponentId,
  ) => Effect.Effect<ReadonlyArray<ComponentDelegationRow>>
  /**
   * Rows of a component's own tables that name a person (its declared `personalData`), by table,
   * read whatever the component's state; a table its migrations never made is skipped.
   */
  readonly personalRows: (
    componentId: ComponentId,
    tables: ReadonlyArray<PersonalTable>,
    userId: UserId,
  ) => Effect.Effect<Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>>
  /** Deletes those rows (or a `sessionlessAccess` table's); returns how many went. */
  readonly erasePersonalRows: (
    componentId: ComponentId,
    tables: ReadonlyArray<PersonalTable>,
    userId: UserId,
  ) => Effect.Effect<number>
}

/** A table of a component's own schema and the column that names a person. */
export interface PersonalTable {
  readonly table: string
  readonly column: string
}

export class ComponentData extends Context.Service<ComponentData, ComponentDataShape>()(
  "@audit/application/ComponentData",
) {}

/** A durable event a component's handler failed on at every attempt. */
export interface FailedComponentEvent {
  readonly eventId: string
  readonly type: string
  readonly itemId: string | null
  readonly attempts: number
  readonly error: string | null
  readonly failedAt: Date
  readonly createdAt: Date
}

/**
 * The durable events waiting for each component (its queue), as the owner manages them. Writing
 * to the queues is `DurableOutbox`, in the transaction of the change; delivering is the runtime.
 */
export interface ComponentEventsShape {
  /**
   * For a component that starts subscribing durably to `types` (installed, installed again, or
   * updated to a version that adds the subscription): queues what it would have got for what
   * already exists. For `ProjectChanged`, a `created` event per project not deleted, so a
   * component can provision what it keeps per project for projects older than itself.
   */
  readonly catchUp: (componentId: ComponentId, types: ReadonlyArray<string>) => Effect.Effect<void>
  /** How many events wait, and those that failed for good, oldest first. */
  readonly backlog: (componentId: ComponentId) => Effect.Effect<{
    readonly waiting: number
    readonly failed: ReadonlyArray<FailedComponentEvent>
  }>
  /** Puts failed events (one, or all with `null`) back in the queue; how many it put back. */
  readonly retry: (componentId: ComponentId, eventId: string | null) => Effect.Effect<number>
  /** Empties the component's queue. */
  readonly drop: (componentId: ComponentId) => Effect.Effect<void>
}

export class ComponentEvents extends Context.Service<ComponentEvents, ComponentEventsShape>()(
  "@audit/application/ComponentEvents",
) {}
