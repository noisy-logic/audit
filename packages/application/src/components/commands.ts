/**
 * The component lifecycle, owner only (`components.manage`):
 *
 * - install: check the package (manifest, engine range, id clash), store it, migrate its schema,
 *   enable it and activate it. A package whose id is installed at a lower version updates it.
 * - update: deactivate the old version, migrate, store and activate the new one. A failed migration
 *   rolls back and the old version runs again; a new version that fails to start after its
 *   migrations ran is left disabled with the error, since the old code may not fit the new schema.
 *   One the owner turned off is updated and stays off.
 * - enable (migrate, enable, activate), disable, uninstall (code goes, data stays) and purge
 *   (schema and secrets go, confirmed by typing the id).
 *
 * Boot components (sign-in providers) load before the server listens and only from the bundled
 * folder: an upload may not be one, nor take the id of one. Their updates are stored at once and
 * take effect at the next start, migrations included, so sign-in never changes under people
 * mid-flight; the component signing people in can be neither disabled, uninstalled nor purged.
 *
 * Before a package runs the owner inspects it (`inspectBundled`, `inspectUpload`): its manifest, its
 * hash and each permission it asks for, explained. Installing and updating need that hash and the
 * permissions the owner accepted; an update asking for more is refused, and the installed version
 * keeps running, until the owner accepts them. The audit entries name the permissions.
 *
 * Installing, updating and enabling need a fresh proof that it is the owner (`consumeProof`). Each
 * step is its own command with its own audit entry, since migrations and activation happen
 * outside the database transaction. A lifecycle change on one instance takes effect on the others
 * at their next start.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import {
  type ComponentId,
  type ComponentManifest,
  isBuiltInFeatureId,
  isReservedComponentId,
  keepsBareNames,
} from "@audit/domain/components/manifest"
import {
  type ComponentConsent,
  type ComponentSource,
  type EnabledComponent,
  type InstalledComponent,
  interfacePlaces,
} from "@audit/domain/components/schema"
import { missingRequirement } from "@audit/domain/components/requirements"
import { compareVersions, parseVersion } from "@audit/domain/components/semver"
import { Conflict, Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Effect, Option, Schema, Semaphore } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { AuthStore } from "../auth/ports.ts"
import { IdentityStore } from "../identity/ports.ts"
import { consumeProof } from "../auth/reauth.ts"
import { AppConfig } from "../shared/config.ts"
import { RoleStore } from "../roles/ports.ts"
import { emit, record } from "../trail.ts"
import { queueLinkBackfill } from "./link-backfill.ts"
import { type Consent, enforcementText, permissionInfo, requireConsent } from "./consent.ts"
import { inspectPackage, type InspectedPackage } from "./package.ts"
import { type OfficialPackage, officialPackages, offeredAtSetup } from "./official.ts"
import {
  ComponentBundles,
  ComponentEvents,
  ComponentRuntime,
  ComponentSchemas,
  ComponentStore,
  type StoredComponent,
} from "./ports.ts"

const requireManage = Effect.gen(function* () {
  const authz = yield* Authz
  yield* authz.requireCapability("components.manage")
})

/** One lifecycle change at a time on this instance. */
const lifecycle = Semaphore.makeUnsafe(1)

/**
 * Runs a lifecycle change holding the lifecycle lock. Waiting for the lock can be interrupted (a
 * client going away); once held, the change runs to the end, so a disconnect never leaves a
 * component half-enabled, an update with migrations but its old code, or a purge unrecorded.
 * Whatever the change did, the components whose required services stopped are blocked after it.
 */
const exclusively = <A, E, R>(change: Effect.Effect<A, E, R>) =>
  lifecycle.withPermit(Effect.uninterruptible(Effect.ensuring(change, blockDependants)))

const requireLoading = Effect.gen(function* () {
  const config = yield* AppConfig
  if (!config.components) {
    return yield* new ValidationError({
      message: "Components are turned off on this server (COMPONENTS=false)",
      field: "component",
    })
  }
})

/**
 * The owner proved it is them again for this (`POST /api/auth/reauthenticate` with the action
 * `components.manage`); the proof is good once, in the session that asked for it.
 */
const confirmOwner = (proof: string | undefined) =>
  Effect.asVoid(
    Effect.andThen(currentUser("components.manage"), consumeProof(proof, "components.manage")),
  )

/** Tells the open connections of whoever holds the component's permissions to check again. */
const rightsChanged = (userIds: ReadonlyArray<UserId>) =>
  Effect.gen(function* () {
    if (userIds.length === 0) return
    yield* emit({
      _tag: "RolesChanged",
      userIds: [...userIds],
      entityId: null,
      projectId: null,
      actorId: actorUserId(yield* CurrentActor),
      version: null,
    })
  })

/**
 * One lifecycle step as its own command: authorized, recorded as `action` with the component id,
 * and announced to clients once it commits. A component's permissions count only while it is
 * enabled, so a step that enables it or ends that changes its holders' rights.
 */
const step = <E = never, R = never>(
  action: string,
  componentId: ComponentId,
  details: Record<string, unknown>,
  run: Effect.Effect<void, E, R> = Effect.void as Effect.Effect<void, E, R>,
) =>
  Command.make(action, {
    input: Schema.Struct({}),
    output: Schema.Void,
    idempotent: false,
    authorize: () => requireManage,
    run: () =>
      Effect.gen(function* () {
        const store = yield* ComponentStore
        const before = (yield* store.find(componentId))?.status
        yield* run
        const after = (yield* store.find(componentId))?.status
        if ((before === "enabled") !== (after === "enabled")) {
          yield* rightsChanged(yield* (yield* RoleStore).componentHolders(componentId))
        }
        yield* record({ action, details: { componentId, ...details } })
        yield* emit({
          _tag: "ComponentsChanged",
          componentId,
          entityId: null,
          projectId: null,
          actorId: null,
          version: null,
        })
      }),
  }).execute({})

const failed = (message: string) => new ValidationError({ message, field: "component" })

/** The event types `manifest` subscribes to durably. */
const durableTypes = (manifest: ComponentManifest | undefined) =>
  (manifest?.contributes?.events?.subscribe ?? [])
    .filter((subscription) => subscription.durable === true)
    .map((subscription) => subscription.type)

/** Marks a component that could not start, keeping it wanted running (it is retried at start). */
const markFailed = (id: ComponentId, status: "failed" | "disabled", message: string) =>
  step(
    "component.failed",
    id,
    { status, error: message },
    Effect.flatMap(ComponentStore, (store) => store.setStatus(id, status, message)),
  )

/** Marks a component whose required services are missing: it starts once they are there. */
const markBlocked = (id: ComponentId, message: string) =>
  step(
    "component.blocked",
    id,
    { error: message },
    Effect.flatMap(ComponentStore, (store) => store.setStatus(id, "blocked", message)),
  )

/**
 * Stops each running component whose required services no longer all run (their provider was
 * disabled, uninstalled, or failed to start or update) and marks it blocked with the reason; it
 * starts again once they are back. One stopped may be another's provider, so it repeats.
 */
const blockDependants = Effect.gen(function* () {
  const store = yield* ComponentStore
  const runtime = yield* ComponentRuntime
  for (;;) {
    const active = (yield* runtime.active()).map((component) => component.manifest)
    const ids = new Set(active.map((manifest) => manifest.id))
    const waiting = (yield* store.list())
      .filter((row) => row.status !== "uninstalled" && !ids.has(row.id))
      .map((row) => row.manifest)
    const stranded = active
      .map((manifest) => ({ manifest, reason: missingRequirement(manifest, active, waiting) }))
      .find((candidate) => candidate.reason !== null)
    if (stranded === undefined) return
    yield* runtime.deactivate(stranded.manifest.id)
    yield* markBlocked(stranded.manifest.id, stranded.reason!)
  }
}).pipe(Effect.catchCause((cause) => Effect.logError("Blocking dependants failed", cause)))

/**
 * Starts the components blocked on a service that may now be there, oldest first; one that
 * starts may unblock the next.
 */
const retryBlocked = Effect.gen(function* () {
  const store = yield* ComponentStore
  const runtime = yield* ComponentRuntime
  let started = true
  while (started) {
    started = false
    for (const row of yield* store.list()) {
      if (row.status !== "blocked") continue
      const outcome = yield* Effect.result(runtime.activate(row))
      if (outcome._tag === "Failure") {
        yield* markFailed(row.id, "failed", outcome.failure.message)
      } else if (outcome.success._tag === "Running") {
        yield* step(
          "component.activated",
          row.id,
          { version: row.version },
          store.setStatus(row.id, "enabled", null),
        )
        started = true
      }
    }
  }
})

/**
 * Activates a stored component; on failure records it and leaves it `onFailure`. One whose
 * required services are missing is left `blocked`, which is not a failure. One that starts may
 * unblock others, and one with link providers picks up the addresses written before it ran.
 */
const activateOrMark = (row: StoredComponent, onFailure: "failed" | "disabled", prefix = "") =>
  Effect.flatMap(ComponentRuntime, (runtime) => runtime.activate(row)).pipe(
    Effect.catchTag("ComponentActivationFailed", (error) =>
      markFailed(row.id, onFailure, `${prefix}${error.message}`).pipe(
        Effect.andThen(Effect.fail(failed(`${prefix}${error.message}`))),
      ),
    ),
    Effect.flatMap((outcome) =>
      outcome._tag === "Blocked"
        ? markBlocked(row.id, outcome.message).pipe(Effect.as(false))
        : retryBlocked.pipe(
            Effect.andThen(
              (row.manifest.contributes?.links ?? []).length > 0
                ? queueLinkBackfill(row.id)
                : Effect.void,
            ),
            Effect.as(true),
          ),
    ),
  )

const migrate = (id: ComponentId, inspected: InspectedPackage) =>
  Effect.gen(function* () {
    const schemas = yield* ComponentSchemas
    const ran = yield* schemas.migrate(id, inspected.migrations)
    if (ran.length > 0)
      yield* step("component.migrated", id, { version: inspected.manifest.version, ran })
  })

const asRow = (stored: StoredComponent | undefined, id: ComponentId) =>
  stored === undefined
    ? Effect.fail(new NotFound({ entity: "component", id }))
    : Effect.succeed(stored)

/** The stored component, which must still be installed. */
const installed = (id: ComponentId) =>
  Effect.gen(function* () {
    const store = yield* ComponentStore
    const row = yield* asRow(yield* store.find(id), id)
    if (row.status === "uninstalled") return yield* new NotFound({ entity: "component", id })
    return row
  })

/** Refused while the component is the active sign-in provider: nobody could sign in after it. */
const requireNotSigningIn = (id: ComponentId, change: string) =>
  Effect.gen(function* () {
    const state = yield* (yield* AuthStore).state()
    if (state.provider === id) {
      return yield* failed(
        `People sign in through ${id}; switch to another sign-in provider before you ${change} it`,
      )
    }
  })

const appVersion = Effect.map(ComponentRuntime, (runtime) => runtime.version)

/**
 * Whether only a bundled package may take `id`: a built-in feature's or an official component's
 * (`isReservedComponentId`), the id of a package in the bundled folder, or of one installed from
 * there. So an upload never takes the place of what the image brings, nor its data.
 */
const reservedId = (id: ComponentId, existing: StoredComponent | undefined) =>
  Effect.gen(function* () {
    if (isReservedComponentId(id) || existing?.source === "bundled") return true
    const bundles = yield* ComponentBundles
    const version = yield* appVersion
    for (const file of yield* bundles.list()) {
      const zip = yield* bundles.open(file)
      if (zip === undefined) continue
      const inspected = yield* Effect.option(inspectPackage(zip, version))
      if (inspected._tag === "Some" && inspected.value.manifest.id === id) return true
    }
    return false
  })

const toInstalled = (row: StoredComponent, active: ReadonlySet<string>): InstalledComponent => ({
  id: row.id,
  name: row.name,
  version: row.version,
  description: row.manifest.description,
  author: row.manifest.author ?? null,
  homepage: row.manifest.homepage ?? null,
  permissions: permissionInfo(row.manifest.permissions),
  status: row.status,
  lastError: row.lastError,
  source: row.source,
  adoptedAt: row.adoptedAt,
  active: active.has(row.id),
  installedAt: row.installedAt,
  updatedAt: row.updatedAt,
})

const describe = (id: ComponentId) =>
  Effect.gen(function* () {
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    const row = yield* asRow(yield* store.find(id), id)
    const active = new Set((yield* runtime.active()).map((component) => component.id))
    return toInstalled(row, active)
  })

/** What the owner reviews before installing or updating to `zip`. */
const consentFor = (zip: Blob) =>
  Effect.gen(function* () {
    yield* requireManage
    const inspected = yield* inspectPackage(zip, yield* appVersion)
    const { manifest } = inspected
    const existing = yield* (yield* ComponentStore).find(manifest.id)
    const before = existing === undefined || existing.status === "uninstalled" ? null : existing
    const consent: ComponentConsent = {
      manifest,
      sha256: inspected.sha256,
      permissions: permissionInfo(manifest.permissions),
      installed:
        before === null
          ? null
          : { version: before.version, permissions: before.manifest.permissions },
      added: manifest.permissions.filter(
        (permission) => before !== null && !before.manifest.permissions.includes(permission),
      ),
      interface: interfacePlaces(manifest),
      enforcement: enforcementText(),
    }
    return consent
  })

/** Inspects a package of the bundled folder: what installing it would ask the owner to accept. */
export const inspectBundled = (file: string) =>
  Effect.gen(function* () {
    yield* requireManage
    const zip = yield* (yield* ComponentBundles).open(file)
    if (zip === undefined) return yield* new NotFound({ entity: "bundled component", id: file })
    return yield* consentFor(zip)
  })

/** Inspects an uploaded package without keeping it; refused unless uploads are on. */
export const inspectUpload = (zip: Blob) =>
  Effect.gen(function* () {
    yield* requireUploads
    return yield* consentFor(zip)
  })

/**
 * Installs or updates from a package the owner chose. The package and the owner's consent are
 * checked before the proof is used up, so a refusal leaves the proof good for the next try.
 */
const installPackage = (
  zip: Blob,
  source: ComponentSource,
  proof: string | undefined,
  consent: Consent,
) =>
  Effect.gen(function* () {
    yield* requireManage
    yield* requireLoading
    const inspected = yield* inspectPackage(zip, yield* appVersion)
    const { manifest } = inspected
    const id = manifest.id
    // A boot component (an auth provider) runs before anyone can sign in: only the image's own.
    if (manifest.phase === "boot" && source !== "bundled") {
      return yield* failed(`${manifest.name} loads before sign-in; only bundled packages may`)
    }
    // Bare item and notification names are those of a built-in feature's stored rows.
    if (keepsBareNames(manifest) && source !== "bundled") {
      return yield* failed(
        `${manifest.name} keeps a built-in feature's names; only bundled packages may`,
      )
    }
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    const actor = yield* CurrentActor
    const installedBy = actor._tag === "user" ? actor.userId : null
    const row = { manifest, bytes: inspected.bytes, sha256: inspected.sha256, source, installedBy }
    const existing = yield* store.find(id)
    if (source !== "bundled" && (yield* reservedId(id, existing))) {
      return yield* failed(
        `${id} is reserved for a component bundled with the server; only its bundled package may use that id`,
      )
    }
    const current = existing === undefined || existing.status === "uninstalled" ? null : existing
    // Nothing changes, and an installed version keeps running, until the owner accepted it all.
    yield* requireConsent(
      consent,
      { sha256: inspected.sha256, permissions: manifest.permissions },
      current?.version ?? null,
    )
    yield* confirmOwner(proof)
    const permissions = manifest.permissions
    const added = permissions.filter(
      (permission) => current !== null && !current.manifest.permissions.includes(permission),
    )
    const order =
      existing === undefined
        ? 1
        : compareVersions(parseVersion(manifest.version)!, parseVersion(existing.version)!)
    // Its kept data was migrated for the version that wrote it: older code may not fit it.
    if (existing?.status === "uninstalled" && order < 0) {
      return yield* failed(
        `${manifest.name} ${existing.version} left its data behind; going back to ${manifest.version} needs a purge of that data first`,
      )
    }

    const events = yield* ComponentEvents
    if (existing === undefined || existing.status === "uninstalled") {
      // Nothing was queued for it while it was not installed: what exists is caught up on.
      yield* step(
        "component.installed",
        id,
        { version: manifest.version, source, sha256: inspected.sha256, permissions },
        store
          .savePackage(row, "disabled")
          .pipe(Effect.andThen(events.catchUp(id, durableTypes(manifest)))),
      )
      yield* migrate(id, inspected).pipe(
        Effect.catchTag("ComponentMigrationFailed", (error) =>
          markFailed(id, "disabled", `Its migrations failed: ${error.message}`).pipe(
            Effect.andThen(Effect.fail(failed(`Its migrations failed: ${error.message}`))),
          ),
        ),
      )
      yield* step(
        "component.enabled",
        id,
        { version: manifest.version },
        store.setStatus(id, "enabled", null),
      )
      if (yield* activateOrMark(yield* installed(id), "failed")) {
        yield* step("component.activated", id, { version: manifest.version })
      }
      return yield* describe(id)
    }

    if (order === 0) {
      return yield* new Conflict({
        message: `${manifest.name} ${manifest.version} is already installed`,
      })
    }
    if (order < 0) {
      return yield* failed(
        `${manifest.name} ${existing.version} is installed; going back to ${manifest.version} is not supported`,
      )
    }

    // A boot component's update waits for the next start, where its migrations run before it
    // loads: the version signing people in now keeps running unchanged until then.
    if (existing.manifest.phase === "boot" || manifest.phase === "boot") {
      yield* step(
        "component.updated",
        id,
        {
          from: existing.version,
          to: manifest.version,
          source,
          sha256: inspected.sha256,
          permissions,
          added,
          atRestart: true,
        },
        store.savePackage(row, existing.status === "disabled" ? "disabled" : "enabled"),
      )
      return yield* describe(id)
    }

    // An update: the old version stops while the new one's migrations run. One the owner turned
    // off stays off; one a fault turned off (its error says so) gets another try.
    const turnedOff = existing.status === "disabled" && existing.lastError === null
    const wasRunning = (yield* runtime.active()).some((component) => component.id === id)
    yield* runtime.deactivate(id)
    const migration = yield* Effect.result(
      Effect.flatMap(ComponentSchemas, (schemas) => schemas.migrate(id, inspected.migrations)),
    )
    if (migration._tag === "Failure") {
      const message = `Update to ${manifest.version} failed in its migrations, nothing changed: ${migration.failure.message}`
      yield* step("component.update_failed", id, {
        from: existing.version,
        to: manifest.version,
        error: message,
      })
      if (wasRunning) yield* activateOrMark(existing, "failed").pipe(Effect.ignore)
      return yield* failed(message)
    }
    const ran = migration.success
    if (ran.length > 0) yield* step("component.migrated", id, { version: manifest.version, ran })
    const subscribed = new Set(durableTypes(existing.manifest))
    yield* step(
      "component.updated",
      id,
      {
        from: existing.version,
        to: manifest.version,
        source,
        sha256: inspected.sha256,
        permissions,
        added,
      },
      store.savePackage(row, turnedOff ? "disabled" : "enabled").pipe(
        Effect.andThen(
          events.catchUp(
            id,
            durableTypes(manifest).filter((type) => !subscribed.has(type)),
          ),
        ),
      ),
    )
    if (turnedOff) return yield* describe(id)
    const running = yield* activateOrMark(
      yield* installed(id),
      // The old code may not fit the migrated schema, so neither version runs.
      ran.length > 0 ? "disabled" : "failed",
      `Version ${manifest.version} failed to start${ran.length > 0 ? " after its migrations ran" : ""}: `,
    )
    if (running) yield* step("component.activated", id, { version: manifest.version })
    return yield* describe(id)
  }).pipe(exclusively)

/** Installs (or updates to) a package from the bundled components folder the owner inspected. */
export const installBundled = (file: string, proof: string | undefined, consent: Consent) =>
  Effect.gen(function* () {
    yield* requireManage
    const bundles = yield* ComponentBundles
    const zip = yield* bundles.open(file)
    if (zip === undefined) return yield* new NotFound({ entity: "bundled component", id: file })
    return yield* installPackage(zip, "bundled", proof, consent)
  })

/** Installs (or updates to) an uploaded package the owner inspected; refused unless uploads are on. */
export const installUpload = (zip: Blob, proof: string | undefined, consent: Consent) =>
  Effect.gen(function* () {
    yield* requireUploads
    return yield* installPackage(zip, "upload", proof, consent)
  })

/** Checked before an upload's body is read. */
export const requireUploads = Effect.gen(function* () {
  yield* requireManage
  const config = yield* AppConfig
  if (!config.componentUploads) {
    return yield* new Forbidden({
      action: "components.manage",
      message:
        "Uploading components is turned off on this server; set COMPONENT_UPLOADS=true to allow it, or install a bundled component",
    })
  }
})

export const enableComponent = (id: ComponentId, proof: string | undefined) =>
  Effect.gen(function* () {
    yield* requireManage
    yield* requireLoading
    yield* confirmOwner(proof)
    const store = yield* ComponentStore
    const row = yield* installed(id)
    const bytes = yield* store.readPackage(id)
    if (bytes === undefined) return yield* new NotFound({ entity: "component", id })
    // Migrations a failed install never finished run now; finished ones are skipped.
    const inspected = yield* inspectPackage(new Blob([bytes]), yield* appVersion)
    yield* migrate(id, inspected).pipe(
      Effect.catchTag("ComponentMigrationFailed", (error) =>
        markFailed(id, "disabled", `Its migrations failed: ${error.message}`).pipe(
          Effect.andThen(Effect.fail(failed(`Its migrations failed: ${error.message}`))),
        ),
      ),
    )
    yield* step(
      "component.enabled",
      id,
      { version: row.version },
      store.setStatus(id, "enabled", null),
    )
    if (yield* activateOrMark(row, "failed")) {
      yield* step("component.activated", id, { version: row.version })
    }
    return yield* describe(id)
  }).pipe(exclusively)

export const disableComponent = (id: ComponentId) =>
  Effect.gen(function* () {
    yield* requireManage
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    const row = yield* installed(id)
    yield* requireNotSigningIn(id, "disable")
    yield* runtime.deactivate(id)
    yield* runtime.retire(id, { dropJobs: false })
    yield* step(
      "component.disabled",
      id,
      { version: row.version },
      store.setStatus(id, "disabled", null),
    )
    return yield* describe(id)
  }).pipe(exclusively)

export const uninstallComponent = (id: ComponentId) =>
  Effect.gen(function* () {
    yield* requireManage
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    const row = yield* installed(id)
    yield* requireNotSigningIn(id, "uninstall")
    yield* runtime.deactivate(id)
    yield* runtime.retire(id, { dropJobs: true })
    yield* step("component.uninstalled", id, { version: row.version }, store.uninstall(id))
    return yield* describe(id)
  }).pipe(exclusively)

/** Drops an uninstalled component's schema and secrets; the owner types its id to confirm. */
export const purgeComponent = (id: ComponentId, confirm: string) =>
  Effect.gen(function* () {
    yield* requireManage
    const store = yield* ComponentStore
    const schemas = yield* ComponentSchemas
    const row = yield* asRow(yield* store.find(id), id)
    if (confirm !== id) {
      return yield* new ValidationError({
        message: `Type the component's id (${id}) to confirm`,
        field: "confirm",
      })
    }
    if (row.status !== "uninstalled") {
      return yield* new ValidationError({
        message: "Uninstall the component before purging its data",
        field: "component",
      })
    }
    yield* requireNotSigningIn(id, "purge")
    // Read before its roles go with the purge: their assignments go too.
    const holders = yield* (yield* RoleStore).componentHolders(id)
    // The purge runs on the owner login; the entry is written once it is done. Someone else's
    // package holding a built-in feature's id keeps the schema: the core migration moved the
    // feature's data there, for its bundled component to adopt at the next start.
    yield* schemas.purge(id, { keepSchema: isBuiltInFeatureId(id) && row.source !== "bundled" })
    yield* step(
      "component.purged",
      id,
      { version: row.version },
      (yield* ComponentEvents).drop(id).pipe(Effect.andThen(rightsChanged(holders))),
    )
  }).pipe(exclusively)

/** The durable events waiting for a component, and those that failed for good. */
export const componentBacklog = (id: ComponentId) =>
  Effect.gen(function* () {
    yield* requireManage
    yield* asRow(yield* (yield* ComponentStore).find(id), id)
    return yield* (yield* ComponentEvents).backlog(id)
  })

/** Puts failed durable events back in the component's queue: one, or all without `eventId`. */
export const retryComponentEvents = (id: ComponentId, eventId: string | null) =>
  Effect.gen(function* () {
    yield* requireManage
    yield* installed(id)
    const events = yield* ComponentEvents
    return yield* Command.make("component.events.retried", {
      input: Schema.Struct({}),
      output: Schema.Number,
      idempotent: false,
      authorize: () => requireManage,
      run: () =>
        Effect.gen(function* () {
          const count = yield* events.retry(id, eventId)
          if (count === 0) {
            return yield* new NotFound({ entity: "failed event", id: eventId ?? id })
          }
          yield* record({
            action: "component.events.retried",
            details: { componentId: id, eventId, count },
          })
          return count
        }),
    }).execute({})
  })

/** Installed and bundled components, for the owner. */
export const listComponents = Effect.gen(function* () {
  yield* requireManage
  const store = yield* ComponentStore
  const runtime = yield* ComponentRuntime
  const bundles = yield* ComponentBundles
  const config = yield* AppConfig
  const active = new Set((yield* runtime.active()).map((component) => component.id))
  const rows = yield* store.list()
  const version = runtime.version
  const available = yield* Effect.forEach(yield* bundles.list(), (file) =>
    Effect.gen(function* () {
      const zip = yield* bundles.open(file)
      const inspected =
        zip === undefined
          ? yield* Effect.fail(new ValidationError({ message: "The file is gone" }))
          : yield* inspectPackage(zip, version)
      const manifest = inspected.manifest
      return {
        file,
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        permissions: permissionInfo(manifest.permissions),
        problem: null,
      }
    }).pipe(
      Effect.catchTag("ValidationError", (error) =>
        Effect.succeed({
          file,
          id: null,
          name: null,
          version: null,
          description: null,
          permissions: [],
          problem: error.message,
        }),
      ),
    ),
  )
  return {
    installed: rows.map((row) => toInstalled(row, active)),
    available,
    uploads: config.componentUploads,
    safeMode: !config.components,
  }
})

/**
 * The components running here, as the web client loads them, each with what it tells the
 * interface of the person (`availability`): one answer at start for any signed-in member.
 */
export const enabledComponents = Effect.gen(function* () {
  const userId = yield* currentUser("components.read")
  const runtime = yield* ComponentRuntime
  const [active, availability] = yield* Effect.all(
    [runtime.active(), runtime.availability(userId)],
    { concurrency: 2 },
  )
  return active.map(({ id, version, manifest, sha256 }): EnabledComponent => ({
    id,
    version,
    name: manifest.name,
    ...(manifest.icon === undefined ? {} : { icon: manifest.icon }),
    contributes: manifest.contributes ?? {},
    permissionsPolicy: manifest.permissionsPolicy ?? [],
    web: manifest.web === undefined ? null : `/components/${id}/${sha256}/${manifest.web}`,
    style: manifest.style === undefined ? null : `/components/${id}/${sha256}/${manifest.style}`,
    availability: availability.get(id) ?? null,
  }))
})

/** Search results from every running component, for the signed-in person. */
export const searchComponents = (text: string) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("search")
    const runtime = yield* ComponentRuntime
    if (text.trim().length === 0) return []
    return yield* runtime.search({ userId, text: text.trim(), limit: 10 })
  })

/**
 * Starts the enabled components (and retries failed and blocked ones) when the server starts, as
 * the system: `boot` ones (auth providers) before it listens, the others once it does. One that
 * fails is marked failed with its error; the others and the server go on. First, before any
 * starts, what a setup that did not finish left is taken back, unless a setup runs elsewhere now.
 */
export const startComponents = (phase: "boot" | "ready") =>
  Effect.gen(function* () {
    if (phase === "boot" && !(yield* (yield* IdentityStore).workspaceExists())) {
      yield* (yield* ComponentSchemas).whileSettingUp(exclusively(takeBackAbandoned), {
        wait: false,
      })
    }
    const config = yield* AppConfig
    if (!config.components) {
      yield* Effect.logWarning("Components are turned off (COMPONENTS=false); none was loaded")
      return
    }
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    // All of them under the lifecycle lock, as a change the owner makes meanwhile could race it:
    // every one registers first, then they activate in dependency order.
    yield* exclusively(
      Effect.gen(function* () {
        const listed = (yield* store.list()).filter(
          (row) =>
            (row.status === "enabled" || row.status === "failed" || row.status === "blocked") &&
            (row.manifest.phase ?? "ready") === phase,
        )
        // A boot component's update was stored to take effect now: its migrations run first,
        // and one whose migrations fail stays down with the reason.
        const wanted: Array<StoredComponent> = []
        for (const row of listed) {
          if (phase !== "boot") {
            wanted.push(row)
            continue
          }
          const migrated = yield* Effect.gen(function* () {
            const bytes = yield* store.readPackage(row.id)
            if (bytes === undefined) return yield* failed("Its package is missing")
            yield* migrate(row.id, yield* inspectPackage(new Blob([bytes]), runtime.version))
          }).pipe(Effect.result)
          if (migrated._tag === "Success") wanted.push(row)
          else {
            const message = `Its migrations failed: ${migrated.failure.message}`
            yield* Effect.logError(`Component ${row.id} failed to start`, message)
            if (row.status !== "failed" || row.lastError !== message)
              yield* markFailed(row.id, "failed", message)
          }
        }
        for (const result of yield* runtime.startAll(wanted)) {
          const row = wanted.find((candidate) => candidate.id === result.id)!
          if (result.outcome === "running") {
            if (row.status !== "enabled") {
              yield* step(
                "component.activated",
                row.id,
                { version: row.version },
                store.setStatus(row.id, "enabled", null),
              )
            }
            continue
          }
          const message = result.message
          if (result.outcome === "blocked") {
            if (row.status !== "blocked" || row.lastError !== message)
              yield* markBlocked(row.id, message)
            continue
          }
          yield* Effect.logError(`Component ${row.id} failed to start`, message)
          if (row.status !== "failed" || row.lastError !== message)
            yield* markFailed(row.id, "failed", message)
        }
      }),
    )
  }).pipe(
    Effect.provideService(CurrentActor, { _tag: "system", reason: "components" }),
    Effect.catchCause((cause) => Effect.logError("Starting components failed", cause)),
  )

/** Takes back a component a setup turned on: stopped, its jobs, data and registry rows gone. */
const takeBack = (id: ComponentId) =>
  Effect.gen(function* () {
    const runtime = yield* ComponentRuntime
    yield* runtime.deactivate(id)
    yield* runtime.retire(id, { dropJobs: true })
    yield* (yield* ComponentSchemas).purge(id, { keepSchema: false })
    yield* (yield* ComponentEvents).drop(id)
  })

/**
/**
 * What a setup that did not finish left behind (its process died before the workspace existed):
 * the official components it turned on, taken back. Only on a database nobody has set up or used
 * (`ComponentSchemas.untouched`), and while the caller holds the setup's lock, so a setup running
 * on another instance keeps what it turned on. One whose tables hold a row is kept, with an
 * error logged: it may be someone's (a restore under way).
 */
const takeBackAbandoned = Effect.gen(function* () {
  if (yield* (yield* IdentityStore).workspaceExists()) return
  const schemas = yield* ComponentSchemas
  if (!(yield* schemas.untouched())) return
  for (const row of yield* (yield* ComponentStore).list()) {
    if (row.source !== "bundled" || !isReservedComponentId(row.id)) continue
    if ((yield* schemas.schemaState(row.id)) === "used") {
      yield* Effect.logError(
        `Component ${row.id} is installed on a database with no workspace and its tables hold rows: it was kept`,
      )
      continue
    }
    yield* takeBack(row.id)
  }
})

/**
 * `createWorkspace` with the entries of the components turned on for it, in one transaction: a
 * workspace never exists without the record of what it was set up with, even when the process
 * dies right after. `createWorkspace` runs inside as a nested command (a savepoint).
 */
const createWorkspaceWith = <A, E, R, E2, R2>(
  createWorkspace: Effect.Effect<A, E, R>,
  chosen: ReadonlyArray<ComponentId>,
  entries: Effect.Effect<void, E2, R2>,
) =>
  Command.make("components.chosen_at_setup", {
    input: Schema.Struct({}),
    output: Schema.Unknown,
    idempotent: false,
    authorize: () => Effect.void,
    run: () =>
      Effect.gen(function* () {
        const created = yield* createWorkspace
        yield* entries
        yield* record({ action: "components.chosen_at_setup", details: { components: chosen } })
        return created as unknown
      }),
  })
    .execute({})
    .pipe(Effect.map((created) => created as A))

/** `turnOnAtSetup`'s work, once it holds its locks. */
const setUpWith = <A, E, R>(
  chosen: ReadonlyArray<string>,
  createWorkspace: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    if (yield* (yield* IdentityStore).workspaceExists()) {
      return yield* new Conflict({ message: "The workspace is already set up" })
    }
    const official = yield* officialPackages
    const wanted = [...new Set(chosen)] as ReadonlyArray<ComponentId>
    for (const id of wanted) {
      const found = official.get(id)
      if (found === undefined || !offeredAtSetup(found)) {
        return yield* new ValidationError({
          message: `${id} is not an official component this server offers at setup`,
          field: "components",
        })
      }
    }
    if (wanted.length > 0) yield* requireLoading
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    const schemas = yield* ComponentSchemas
    yield* takeBackAbandoned
    for (const id of wanted) {
      // Left as it was where someone's data may be (a restore under way): a failure below takes
      // back only what this setup made.
      if ((yield* store.find(id)) !== undefined || (yield* schemas.schemaState(id)) !== "absent") {
        return yield* new ValidationError({
          message: `${id} already has data on this database, which has no workspace`,
          field: "components",
        })
      }
    }
    // What this setup stored, and of those what it migrated, in order.
    const stored: Array<ComponentId> = []
    const turnedOn: Array<{ readonly id: ComponentId; readonly ran: ReadonlyArray<string> }> = []
    const turnOn = Effect.gen(function* () {
      for (const id of wanted) {
        const { inspected } = official.get(id)!
        stored.push(id)
        yield* store.savePackage(
          {
            manifest: inspected.manifest,
            bytes: inspected.bytes,
            sha256: inspected.sha256,
            source: "bundled",
            installedBy: null,
          },
          "disabled",
        )
        const ran = yield* schemas.migrate(id, inspected.migrations)
        turnedOn.push({ id, ran })
        yield* store.setStatus(id, "enabled", null)
        const outcome = yield* runtime.activate(yield* installed(id))
        if (outcome._tag === "Blocked") {
          return yield* new ValidationError({ message: outcome.message, field: "components" })
        }
      }
    })
    const failure = (id: ComponentId | undefined, message: string) =>
      new ValidationError({
        message:
          id === undefined
            ? message
            : `Turning on ${official.get(id)?.inspected.manifest.name ?? id} failed, so nothing was set up: ${message}`,
        field: "components",
      })
    const started = yield* turnOn.pipe(
      Effect.catchTags({
        // Its migrations ran in one transaction that rolled back: it is not in `turnedOn` yet.
        ComponentMigrationFailed: (error) =>
          Effect.fail(failure(wanted[turnedOn.length], error.message)),
        ComponentActivationFailed: (error) =>
          Effect.fail(failure(wanted[turnedOn.length - 1], error.message)),
        ValidationError: (error) =>
          Effect.fail(failure(wanted[turnedOn.length - 1], error.message)),
        NotFound: (error) => Effect.fail(failure(wanted[turnedOn.length - 1], error.message)),
      }),
      Effect.andThen(
        Effect.gen(function* () {
          if (wanted.length === 0) return yield* createWorkspace
          return yield* createWorkspaceWith(createWorkspace, wanted, entriesOf(official, turnedOn))
        }),
      ),
      Effect.exit,
    )
    if (started._tag === "Failure") {
      // Everything it stored, migrated or started, after a defect too: the next try starts from
      // nothing.
      for (const id of stored.toReversed()) yield* takeBack(id)
      return yield* Effect.failCause(started.cause)
    }
    return started.value
  })

/** The lifecycle entries of the components a setup turned on, as `install` and `enable` write. */
const entriesOf = (
  official: ReadonlyMap<string, OfficialPackage>,
  turnedOn: ReadonlyArray<{ readonly id: ComponentId; readonly ran: ReadonlyArray<string> }>,
) =>
  Effect.gen(function* () {
    for (const { id, ran } of turnedOn) {
      const { inspected } = official.get(id)!
      const version = inspected.manifest.version
      yield* step("component.installed", id, {
        version,
        source: "bundled",
        sha256: inspected.sha256,
        permissions: inspected.manifest.permissions,
        atSetup: true,
      })
      if (ran.length > 0) yield* step("component.migrated", id, { version, ran })
      yield* step("component.enabled", id, { version })
      yield* step("component.activated", id, { version })
    }
  })

/**
 * Turns on the official components chosen at setup, then runs `createWorkspace`, as one step: each
 * chosen component is installed from the bundled folder, migrated and started before the
 * workspace exists; when one of them fails, or the workspace cannot be made, every one of them is
 * taken back (stopped, its data and rows gone) and the setup fails, naming the component, so the
 * next try starts from nothing. What a setup that did not finish left is taken back first. Each
 * step's entries are written once the workspace exists. Runs as the system, holding the setup's
 * lock (one setup at a time across instances) and the lifecycle lock.
 */
export const turnOnAtSetup = <A, E, R>(
  chosen: ReadonlyArray<string>,
  createWorkspace: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const schemas = yield* ComponentSchemas
    const done = yield* schemas.whileSettingUp(exclusively(setUpWith(chosen, createWorkspace)), {
      wait: true,
    })
    // Waiting for the lock, it always runs.
    return Option.getOrThrow(done)
  })
