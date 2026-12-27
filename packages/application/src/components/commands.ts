/**
 * The component lifecycle, owner only (`components.manage`):
 *
 * - install: check the package (manifest, engine range, id clash), store it, migrate its schema,
 *   enable it and activate it. A package whose id is installed at a lower version updates it.
 * - update: deactivate the old version, migrate, store and activate the new one. A failed migration
 *   rolls back and the old version runs again; a new version that fails to start after its
 *   migrations ran is left disabled with the error, since the old code may not fit the new schema.
 * - enable (migrate, enable, activate), disable, uninstall (code goes, data stays) and purge
 *   (schema and secrets go, confirmed by typing the id).
 *
 * Installing, updating and enabling need the owner's password (or a two-factor code) again. Each
 * step is its own command with its own audit entry, since migrations and activation happen
 * outside the database transaction. A lifecycle change on one instance takes effect on the others
 * at their next start.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import type { ComponentId, ComponentManifest } from "@audit/domain/components/manifest"
import type {
  ComponentSource,
  EnabledComponent,
  InstalledComponent,
  ReauthProof,
} from "@audit/domain/components/schema"
import { missingRequirement } from "@audit/domain/components/requirements"
import { compareVersions, parseVersion } from "@audit/domain/components/semver"
import { Conflict, Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Effect, Schema, Semaphore } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { Reauthentication } from "../identity/ports.ts"
import { AppConfig } from "../shared/config.ts"
import { RoleStore } from "../roles/ports.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { emit, record } from "../trail.ts"
import { queueLinkBackfill } from "./link-backfill.ts"
import { inspectPackage, type InspectedPackage } from "./package.ts"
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

/** Refused confirmations allowed per person; past them, no credential is even checked. */
const REAUTH_BUCKET = "reauth"

const requireLoading = Effect.gen(function* () {
  const config = yield* AppConfig
  if (!config.components) {
    return yield* new ValidationError({
      message: "Components are turned off on this server (COMPONENTS=false)",
      field: "component",
    })
  }
})

const refused = (message: string) => new Forbidden({ action: "components.manage", message })

/** An audit entry for a refused confirmation, as failed sign-ins have. */
const recordRefusal = (reason: string) =>
  Command.make("component.confirmation_failed", {
    input: Schema.Struct({}),
    output: Schema.Void,
    idempotent: false,
    authorize: () => Effect.void,
    run: () => record({ action: "component.confirmation_failed", details: { reason } }),
  }).execute({})

/** Checks the proof itself; `null` when it is accepted, else why not. */
const checkProof = (userId: UserId, proof: ReauthProof) =>
  Effect.gen(function* () {
    const reauth = yield* Reauthentication
    // A code stands in for the password only where there is no password: with one, it would
    // trade the password for a six-digit search.
    if (yield* reauth.hasPassword(userId)) {
      if (proof.password === undefined || proof.password.length === 0) return "missing" as const
      const outcome = yield* reauth.password(userId, proof.password)
      return outcome === "ok" ? null : "The password is not correct"
    }
    if (proof.totpCode === undefined) {
      return "This account has no password; confirm with a code from your authenticator app instead"
    }
    const outcome = yield* reauth.totp(userId, proof.totpCode)
    if (outcome === "ok") return null
    return outcome === "wrong"
      ? "The two-factor code is not correct"
      : "This account has neither a password nor an authenticator app to confirm with; set a password first"
  })

/**
 * The owner proves it is them again: their password, or for an account without one, a current
 * code from their authenticator app. Passkeys cannot be checked here without a browser ceremony.
 * Runs inside the lifecycle lock, so parallel attempts are counted one after the other: once 10
 * were refused within 15 minutes, the next is refused without checking anything. Each refusal is
 * recorded in the audit trail.
 */
const confirmOwner = (proof: ReauthProof) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("components.manage")
    const limiter = yield* RateLimiter
    yield* limiter.peek(REAUTH_BUCKET, userId)
    const problem = yield* checkProof(userId, proof)
    if (problem === null) return
    if (problem === "missing") {
      return yield* new ValidationError({
        message: "Enter your password to confirm",
        field: "password",
      })
    }
    yield* limiter.check(REAUTH_BUCKET, userId).pipe(Effect.ignore)
    yield* recordRefusal(problem)
    return yield* refused(problem)
  })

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

const appVersion = Effect.map(ComponentRuntime, (runtime) => runtime.version)

const toInstalled = (row: StoredComponent, active: ReadonlySet<string>): InstalledComponent => ({
  id: row.id,
  name: row.name,
  version: row.version,
  description: row.manifest.description,
  author: row.manifest.author ?? null,
  homepage: row.manifest.homepage ?? null,
  permissions: row.manifest.permissions,
  status: row.status,
  lastError: row.lastError,
  source: row.source,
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

/** Installs or updates from a package the owner chose; the password check comes first. */
const installPackage = (zip: Blob, source: ComponentSource, proof: ReauthProof) =>
  Effect.gen(function* () {
    yield* requireManage
    yield* requireLoading
    yield* confirmOwner(proof)
    const inspected = yield* inspectPackage(zip, yield* appVersion)
    const { manifest } = inspected
    const id = manifest.id
    // A boot component (an auth provider) runs before anyone can sign in: only the image's own.
    if (manifest.phase === "boot" && source !== "bundled") {
      return yield* failed(`${manifest.name} loads before sign-in; only bundled packages may`)
    }
    const store = yield* ComponentStore
    const runtime = yield* ComponentRuntime
    const actor = yield* CurrentActor
    const installedBy = actor._tag === "user" ? actor.userId : null
    const row = { manifest, bytes: inspected.bytes, sha256: inspected.sha256, source, installedBy }
    const existing = yield* store.find(id)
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
        { version: manifest.version, source, sha256: inspected.sha256 },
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

    // An update: the old version stops while the new one's migrations run.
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
      { from: existing.version, to: manifest.version, source, sha256: inspected.sha256 },
      store.savePackage(row, "enabled").pipe(
        Effect.andThen(
          events.catchUp(
            id,
            durableTypes(manifest).filter((type) => !subscribed.has(type)),
          ),
        ),
      ),
    )
    const running = yield* activateOrMark(
      yield* installed(id),
      // The old code may not fit the migrated schema, so neither version runs.
      ran.length > 0 ? "disabled" : "failed",
      `Version ${manifest.version} failed to start${ran.length > 0 ? " after its migrations ran" : ""}: `,
    )
    if (running) yield* step("component.activated", id, { version: manifest.version })
    return yield* describe(id)
  }).pipe(exclusively)

/** Installs (or updates to) a package from the bundled components folder. */
export const installBundled = (file: string, proof: ReauthProof) =>
  Effect.gen(function* () {
    yield* requireManage
    const bundles = yield* ComponentBundles
    const zip = yield* bundles.open(file)
    if (zip === undefined) return yield* new NotFound({ entity: "bundled component", id: file })
    return yield* installPackage(zip, "bundled", proof)
  })

/** Installs (or updates to) an uploaded package; refused unless the server allows uploads. */
export const installUpload = (zip: Blob, proof: ReauthProof) =>
  Effect.gen(function* () {
    yield* requireUploads
    return yield* installPackage(zip, "upload", proof)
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

export const enableComponent = (id: ComponentId, proof: ReauthProof) =>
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
    // Read before its roles go with the purge: their assignments go too.
    const holders = yield* (yield* RoleStore).componentHolders(id)
    // The purge runs on the owner login; the entry is written once it is done.
    yield* schemas.purge(id)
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
        permissions: manifest.permissions,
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

/** The components running here, as the web client loads them: any signed-in member. */
export const enabledComponents = Effect.gen(function* () {
  yield* currentUser("components.read")
  const runtime = yield* ComponentRuntime
  return (yield* runtime.active()).map(({ id, version, manifest, sha256 }): EnabledComponent => ({
    id,
    version,
    name: manifest.name,
    contributes: manifest.contributes ?? {},
    permissionsPolicy: manifest.permissionsPolicy ?? [],
    web: manifest.web === undefined ? null : `/components/${id}/${sha256}/${manifest.web}`,
    style: manifest.style === undefined ? null : `/components/${id}/${sha256}/${manifest.style}`,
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
 * fails is marked failed with its error; the others and the server go on.
 */
export const startComponents = (phase: "boot" | "ready") =>
  Effect.gen(function* () {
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
        const wanted = (yield* store.list()).filter(
          (row) =>
            (row.status === "enabled" || row.status === "failed" || row.status === "blocked") &&
            (row.manifest.phase ?? "ready") === phase,
        )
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
