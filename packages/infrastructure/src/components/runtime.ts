/**
 * Runs components in this process. A component is trusted like the server itself (no sandbox):
 * its package is unpacked to a cache folder under DATA_DIR named by its SHA-256 (checked against
 * the hash stored with it), its server module imported from there, and its `register` then
 * `activate` called with a host built on the application's use cases (`host.ts`). Everything it
 * registers (routes, hooks, jobs, event handlers, services, item types) is kept per component,
 * checked against its manifest, and dropped when it stops.
 *
 * Components start in dependency order: one whose required service has no running provider is
 * `blocked`, not failed, and nothing of it runs. Every call into a component is time-limited and
 * caught: a component that throws or hangs answers 500 (or 504), is logged with its id, and never
 * takes the server or another component down; a service whose provider stopped answers
 * `ServiceUnavailable`.
 */
import { componentJob, componentScheduleKey, findMember } from "@audit/application/components/host"
import { ComponentHooks, type ComponentHooksShape } from "@audit/application/components/hooks"
import { Contributions, type Ranker } from "@audit/application/contributions"
import {
  type ActivationOutcome,
  type ActiveComponent,
  ComponentActivationFailed,
  ComponentRuntime,
  ComponentStore,
  type ComponentToRun,
  type StartResult,
} from "@audit/application/components/ports"
import { sha256Hex } from "@audit/application/components/package"
import { type LinkAnswer, LinkDirectory, proxiedCard } from "@audit/application/components/links"
import { SETTINGS_SIGNAL, type SettingsSignal } from "@audit/application/components/settings"
import { DELEGATION_REVOKED_SIGNAL } from "@audit/application/components/services"
import { InstanceSignals } from "@audit/application/shared/signals"
import { AuthProviders } from "@audit/application/auth/provider"
import { ProviderHttp } from "@audit/application/auth/provider-http"
import { Secrets } from "@audit/application/shared/secrets"
import { type CachedLinkCard, linkText, normalizeCard } from "@audit/domain/components/links"
import {
  type ItemResolver,
  ItemResolvers,
  registerComponentItemTypes,
  registerComponentNotificationKinds,
} from "@audit/application/items"
import { registerComponentAccess } from "@audit/application/roles/commands"
import type { ApplicationServices } from "@audit/application/services"
import { AppConfig, type ComponentPrivateHost } from "@audit/application/shared/config"
import { EventBus } from "@audit/application/shared/event-bus"
import { Jobs } from "@audit/application/shared/jobs"
import { Transactions } from "@audit/application/shared/transactions"
import { ZipArchive } from "@audit/application/shared/zip"
import type {
  ComponentEvent,
  ComponentFetchInit,
  ComponentRequest,
  ComponentServer,
  ComponentUserRequest,
  LinkResolution,
  ServerHost,
} from "@audit/component-sdk/server"
import { CurrentActor } from "@audit/domain/actor"
import { contributionProblems } from "@audit/domain/components/contributions"
import { missingRequirement } from "@audit/domain/components/requirements"
import { hookFailurePolicy } from "@audit/domain/components/hooks"
import {
  type ComponentId,
  isPackagePath,
  type LocalizedText,
  storedItemType,
} from "@audit/domain/components/manifest"
import { COMPONENT_MAX_ENTRIES, type ComponentSearchGroup } from "@audit/domain/components/schema"
import { parseRange, parseVersion, satisfies } from "@audit/domain/components/semver"
import { ValidationError } from "@audit/domain/errors"
import type { DomainEvent } from "@audit/domain/events"
import type { EntityId, UserId } from "@audit/domain/ids"
import type { EntityType } from "@audit/domain/entity"
import { Cause, Context, Effect, Exit, Layer, Semaphore, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { isIP } from "node:net"
import { dirname, join, relative, resolve, sep } from "node:path"
import {
  isLinkLocalAddress,
  isLocalName,
  isPublicAddress,
  normalizeHost,
  type Resolve,
  resolveHost,
} from "../address.ts"
import { type FetchFn, pinnedFetch } from "../pinned-fetch.ts"
import {
  buildHost,
  declaredSchedule,
  emptyRegistrations,
  type HostEntry,
  type JobHandler,
  makePerson,
} from "./host.ts"
import {
  codeFailed,
  ComponentCodeFailed,
  type ComponentLimits,
  defaultComponentLimits,
  messageOf,
  TimedOut,
  withTimeout,
} from "./limits.ts"
import {
  type Delivery,
  type DeliveryPolicy,
  deliveries,
  eventType,
} from "../persistence/component-events.ts"
import { compile, limitBody, match, type Route } from "./routes.ts"
import { componentAuthProvider } from "./auth-provider.ts"

export { type ComponentLimits, defaultComponentLimits } from "./limits.ts"

/** Jobs handled at once on this instance across components; each component runs one at a time. */
const JOB_CONCURRENCY = 4

/**
 * Durable deliveries: a lease of 10 s renewed every 3 s, so a crashed instance's delivery goes on
 * elsewhere within seconds while a live one's is never taken; retries after 1 s doubling up to
 * 10 min, 20 attempts (about two hours) before an event fails for good. Each instance also looks
 * at every queue once a second, for events committed on other instances.
 */
export const defaultDeliveryPolicy: DeliveryPolicy & { readonly pollMs: number } = {
  leaseMs: 10_000,
  retryMs: 1_000,
  retryMaxMs: 10 * 60_000,
  attempts: 20,
  pollMs: 1_000,
}

/** A job of a component that is not running waits this long before it is looked at again. */
const PARK_MS = 60 * 60_000
/** A staging folder older than this was left by a crash; unpacking takes seconds. */
const STAGING_MS = 10 * 60_000

/** The id of the parked copy of job `id`: the same for every attempt of that job. */
const parkedId = (id: string) => {
  const hex = sha256Hex(`parked:${id}`)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const CONTENT_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
}

/** What `host.net.resolvePublic` and `host.net.fetch` reject with; `code` says whether a retry may help. */
class NetError extends Error {
  constructor(
    message: string,
    readonly code: "unresolved" | "not_public" | "refused" | "timeout" | "too_large",
  ) {
    super(message)
  }
}

/**
 * A code-split chunk of the web bundle: a `.js` file in the `chunks` folder beside it, which the
 * package builder writes for the bundle's dynamic `import()`s.
 */
const isWebChunk = (web: string | undefined, file: string): boolean => {
  if (web === undefined) return false
  const folder = dirname(web)
  const prefix = folder === "." ? "chunks/" : `${folder}/chunks/`
  return (
    file.startsWith(prefix) && /^[A-Za-z0-9_-][A-Za-z0-9._-]*\.js$/.test(file.slice(prefix.length))
  )
}

/** A component loaded and registered, not yet started. */
interface Loaded {
  readonly entry: Running
  readonly server: ComponentServer | undefined
}

interface Running extends HostEntry {
  readonly sha256: string
  readonly dir: string
  readonly host: ServerHost
  /** The signals of its runs in progress, aborted when it stops. */
  readonly runs: Set<AbortController>
  /** Unmarks its code as loaded (see `hold`); does nothing when it has no server module. */
  release: () => void
  stop: (() => Promise<void>) | undefined
  /** Undo what it registered in core (its item resolvers). */
  readonly removers: Array<Effect.Effect<void>>
}

export interface ComponentHeaders {
  /** Sources added per CSP directive by the running components. */
  readonly csp: Readonly<Record<string, ReadonlyArray<string>>>
  /** Browser features the running components' pages may use. */
  readonly permissionsPolicy: ReadonlyArray<string>
}

export interface ComponentAsset {
  readonly body: Blob
  readonly contentType: string
}

/** A person's hold on one component request, as the server tracks it. */
export interface MemberRequestAccess {
  /** Fires when the hold ends. */
  readonly signal: AbortSignal
  /** Ends the hold once the person may no longer read any of these items. */
  readonly endWhenUnreadable: (itemIds: ReadonlyArray<string>) => void
}

/**
 * The HTTP side of the running components, for the server's routes: a plain promise API the
 * composition hands to the HTTP app.
 */
export interface ComponentGatewayShape {
  /**
   * `/api/components/<id><path>`; `undefined` when the component or route does not exist.
   * `access` is the person's hold on this request; their handle ends with it.
   */
  readonly route: (
    id: string,
    path: string,
    request: Request,
    userId: string,
    access: MemberRequestAccess,
  ) => Promise<Response | undefined>
  /** `/hooks/<id><path>`; `undefined` when the component or hook does not exist. */
  readonly hook: (id: string, path: string, request: Request) => Promise<Response | undefined>
  /**
   * A path a running component declared as a stable public alias, served by its hook of the same
   * path; `undefined` when none claims it.
   */
  readonly alias: (path: string, request: Request) => Promise<Response | undefined>
  /** A web file of a running component, by its package's hash. */
  readonly asset: (id: string, sha256: string, file: string) => ComponentAsset | undefined
  /** What the running components add to the security headers. */
  readonly headers: () => ComponentHeaders
}

export class ComponentGateway extends Context.Service<ComponentGateway, ComponentGatewayShape>()(
  "@audit/infrastructure/ComponentGateway",
) {}

const emptyHeaders: ComponentHeaders = { csp: {}, permissionsPolicy: [] }

const headersOf = (running: Iterable<Running>): ComponentHeaders => {
  const csp: Record<string, Set<string>> = {}
  const features = new Set<string>()
  for (const { manifest } of running) {
    for (const [directive, sources] of Object.entries(manifest.csp ?? {})) {
      const set = (csp[directive] ??= new Set())
      for (const source of sources ?? []) set.add(source)
    }
    for (const feature of manifest.permissionsPolicy ?? []) features.add(feature)
  }
  return {
    csp: Object.fromEntries(Object.entries(csp).map(([key, set]) => [key, [...set].toSorted()])),
    permissionsPolicy: [...features].toSorted(),
  }
}

export interface ComponentRuntimeOptions {
  /** The running audit version, which packages' engine ranges are checked against. */
  readonly version: string
  readonly limits?: Partial<ComponentLimits>
  /**
   * `false` in one-off processes (the CLI): no event handlers and no job worker, so nothing a
   * component queued runs there.
   */
  readonly worker?: boolean
  /** How durable events are leased, retried and looked for; tests shorten it. */
  readonly delivery?: Partial<typeof defaultDeliveryPolicy>
}

/** A date a component gave, or `null` when it gave none or not a date. */
const validDate = (value: Date | string | undefined): Date | null => {
  if (value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** A localized manifest text as the registries store it: always an object with `en`. */
const localized = (text: LocalizedText): { readonly en: string } & Record<string, string> =>
  typeof text === "string"
    ? { en: text }
    : (text as { readonly en: string } & Record<string, string>)

/** An alias path with its parameters unnamed: `/r/:id` and `/r/:key` serve the same paths. */
const aliasShape = (path: string) => path.replaceAll(/:[^/]+/g, ":")

/** Which editable fields each before-hook may answer, and the value kind of each. */
const HOOK_FIELDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "message.beforeCreate": ["markdown"],
  "message.beforeUpdate": ["markdown"],
  "task.beforeCreate": ["title"],
  "task.beforeUpdate": ["title"],
  "doc.beforeCreate": ["title"],
  "doc.beforeUpdate": ["title"],
  "file.beforeStore": ["name"],
  "invite.beforeCreate": [],
  "auth.beforeSignIn": [],
}

/** `ComponentRuntime`, `ComponentGateway` and `ComponentHooks` over one set of running components. */
export const componentRuntimeLayer = (options: ComponentRuntimeOptions) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const limits = { ...defaultComponentLimits, ...options.limits }
      const context = yield* Effect.context<ApplicationServices | SqlClient.SqlClient>()
      const config = yield* AppConfig
      const store = yield* ComponentStore
      const archive = yield* ZipArchive
      const jobs = yield* Jobs
      const bus = yield* EventBus
      const sql = yield* SqlClient.SqlClient
      const resolvers = yield* ItemResolvers
      const links = yield* LinkDirectory
      const secrets = yield* Secrets
      const authProviders = yield* AuthProviders
      const providerHttp = yield* ProviderHttp
      const running = new Map<string, Running>()
      let headers = emptyHeaders
      // Absolute: modules are imported from it, and a relative DATA_DIR (the default) would be
      // read against this file's folder instead of the working directory.
      const cacheRoot = resolve(config.dataDir, "components")
      /** Packages unpacked by this process: an earlier process's folder is never trusted. */
      const unpacked = new Set<string>()
      /** Set once the layer shuts down: an activation finishing later is stopped at once. */
      let disposed = false

      /** Runs a use case for a component; a failure rejects with its message. */
      const runEffect = async <A, E>(
        effect: Effect.Effect<A, E, ApplicationServices | SqlClient.SqlClient>,
      ): Promise<A> => {
        const exit = await Effect.runPromiseExitWith(context)(effect)
        if (Exit.isSuccess(exit)) return exit.value
        const failure = Cause.squash(exit.cause)
        // A component gets back the error its own code threw, not our wrapper.
        const error = failure instanceof ComponentCodeFailed ? failure.cause : failure
        throw error instanceof Error ? error : new Error(messageOf(error))
      }

      const log = (
        id: string,
        level: "info" | "warn" | "error",
        message: string,
        details?: unknown,
      ) =>
        Effect.runForkWith(context)(
          (level === "info"
            ? Effect.logInfo(message, details)
            : level === "warn"
              ? Effect.logWarning(message, details)
              : Effect.logError(message, details)
          ).pipe(Effect.annotateLogs({ component: id })),
        )

      // A settings change on any instance reaches the component's handlers here.
      yield* (yield* InstanceSignals).subscribe(SETTINGS_SIGNAL, (data) =>
        Effect.promise(async () => {
          const signal = data as SettingsSignal
          const entry = running.get(signal.componentId)
          if (entry === undefined) return
          const { componentId: _, ...change } = signal
          for (const handler of entry.settingsHandlers) {
            await withTimeout(
              async () => handler(change),
              limits.eventMs,
              "A settings change handler",
            ).catch((error: unknown) =>
              log(entry.id, "warn", "A settings change handler failed", messageOf(error)),
            )
          }
        }),
      )
      // So does a revoked delegation, which only the component it was given to hears of.
      yield* (yield* InstanceSignals).subscribe(DELEGATION_REVOKED_SIGNAL, (data) =>
        Effect.promise(async () => {
          const { componentId, delegationId, userId } = data as {
            readonly componentId: string
            readonly delegationId: string
            readonly userId: string
          }
          const entry = running.get(componentId)
          if (entry === undefined) return
          for (const handler of entry.revokedHandlers) {
            await withTimeout(
              async () => handler({ delegationId, userId }),
              limits.eventMs,
              "A revocation handler",
            ).catch((error: unknown) =>
              log(entry.id, "warn", "A revocation handler failed", messageOf(error)),
            )
          }
        }),
      )

      // A component's own timers and sockets run outside every call the host makes, so an error
      // there would end the process (and, with a restart policy, loop on the same component).
      // While some component's code is loaded, such errors are logged instead.
      const unhandled = (error: unknown) =>
        log(
          "components",
          "error",
          "Unhandled error outside any request, most likely in a component",
          Cause.pretty(Cause.die(error)),
        )
      let live = 0
      /** Marks one component's code loaded; the returned function, called once, unmarks it. */
      const hold = () => {
        if (live++ === 0) {
          process.on("unhandledRejection", unhandled)
          process.on("uncaughtException", unhandled)
        }
        let held = true
        return () => {
          if (!held) return
          held = false
          if (--live === 0) {
            process.off("unhandledRejection", unhandled)
            process.off("uncaughtException", unhandled)
          }
        }
      }

      /**
       * The unpacked package. Each process reads it again from the stored bytes, checked against
       * the stored hash, the first time it runs it: files left in DATA_DIR are never imported
       * unchecked. A folder that holds exactly these files stays: another server of the workspace,
       * started at the same moment on the same DATA_DIR, may be importing from it.
       */
      const unpack = async (component: ComponentToRun): Promise<string> => {
        const dir = join(cacheRoot, component.sha256)
        if (unpacked.has(component.sha256)) return dir
        const bytes = await runEffect(store.readPackage(component.id))
        if (bytes === undefined) throw new Error("Its package is not stored")
        if (sha256Hex(bytes) !== component.sha256) {
          throw new Error("Its stored package does not match its SHA-256; reinstall it")
        }
        const zip = new Blob([bytes])
        const names = new Set<string>()
        /** Whether the folder already holds this package's files, all of them and no others. */
        const holds = async () => {
          const there = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
          const files = there.filter((entry) => !entry.isDirectory())
          if (names.size === 0 || files.length !== names.size) return false
          for (const file of files) {
            const path = join(file.parentPath, file.name)
            const name = relative(dir, path)
            if (!file.isFile() || !names.has(name)) return false
            const [found, stored] = await Promise.all([
              Bun.file(path).bytes(),
              Bun.file(join(staging, name)).bytes(),
            ])
            if (!Buffer.from(found.buffer, found.byteOffset, found.byteLength).equals(stored))
              return false
          }
          return true
        }
        const staging = `${dir}.${randomUUID()}.tmp`
        try {
          const entries = await runEffect(archive.list(zip, { maxEntries: COMPONENT_MAX_ENTRIES }))
          for (const entry of entries) {
            const name = entry.directory ? entry.name.slice(0, -1) : entry.name
            if (entry.symlink || !isPackagePath(name)) throw new Error(`Unsafe entry ${entry.name}`)
            const target = resolve(staging, name)
            if (!target.startsWith(`${staging}${sep}`))
              throw new Error(`Unsafe entry ${entry.name}`)
            if (entry.directory) {
              await mkdir(target, { recursive: true })
              continue
            }
            await mkdir(dirname(target), { recursive: true })
            await Bun.write(target, await runEffect(archive.read(zip, entry)))
            names.add(relative(staging, target))
          }
          while (!(await holds())) {
            // What is there is not this package. A server that starts at the same moment may put
            // its own copy there first: then that one is looked at.
            await rm(dir, { recursive: true, force: true })
            try {
              await rename(staging, dir)
              break
            } catch (error) {
              const { code } = error as NodeJS.ErrnoException
              if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error
            }
          }
        } finally {
          await rm(staging, { recursive: true, force: true })
        }
        unpacked.add(component.sha256)
        return dir
      }

      /**
       * Providers loaded, not activated, for a one-off command or demo data of a component that
       * requires them (see `withLoaded`).
       */
      const lent = new Map<string, Running>()

      /** The running (or lent) provider of `service`. */
      const provider = (service: string) =>
        [...running.values(), ...lent.values()].find(
          (entry) => entry.services.has(service) && !entry.closed,
        )

      /** The running components that implement an extension point. */
      const implementers = (service: string) =>
        [...running.values()].filter((entry) => entry.implementations.has(service) && !entry.closed)

      /**
       * Why `manifest` cannot start beside the running components: one of its aliases is served,
       * or one of its link patterns claimed, by another.
       */
      const claimedElsewhere = (manifest: ComponentToRun["manifest"]) => {
        for (const alias of manifest.contributes?.aliases ?? []) {
          const other = [...running.values()].find(
            (entry) =>
              entry.id !== manifest.id &&
              (entry.manifest.contributes?.aliases ?? []).some(
                (served) => aliasShape(served.path) === aliasShape(alias.path),
              ),
          )
          if (other !== undefined) return `Its alias ${alias.path} is already served by ${other.id}`
        }
        // One address is one outside thing: two providers for a pattern would give it two keys.
        for (const link of manifest.contributes?.links ?? []) {
          for (const pattern of link.patterns) {
            const other = [...running.values()].find(
              (entry) =>
                entry.id !== manifest.id &&
                (entry.manifest.contributes?.links ?? []).some((claimed) =>
                  claimed.patterns.includes(pattern),
                ),
            )
            if (other !== undefined) {
              return `Its link pattern ${pattern} is already claimed by ${other.id}`
            }
          }
        }
        return null
      }

      const hostContext = {
        limits,
        url: config.url.origin,
        runEffect,
        log,
        compile,
        provider,
        implementers,
        resolvePublic,
        providerHttp,
        connections: Semaphore.makeUnsafe(limits.transactions),
        fetch: policedFetchWith(resolveHost, config.componentPrivateHosts),
      }

      /** Calls a stop function, bounded and logged; it never throws. */
      const callStop = (id: string, stop: () => Promise<void>) =>
        withTimeout(stop, limits.stopMs, "Stopping").catch((error: unknown) =>
          log(id, "error", "Component failed to stop cleanly", messageOf(error)),
        )

      /** Ends a component that was loaded: its stop function, what it registered, its code. */
      const close = async (entry: Running) => {
        // Core stops asking it (item routes, links) before its host stops answering, so a page
        // rendered while it stops shows plain titles instead of logging a failure.
        for (const remove of entry.removers.splice(0)) await runEffect(remove)
        entry.closed = true
        for (const controller of entry.runs) controller.abort(new Error(`${entry.id} stopped`))
        const stop = entry.stop
        entry.stop = undefined
        if (stop !== undefined) await callStop(entry.id, stop)
        entry.release()
      }

      const deactivate = async (id: string) => {
        const entry = running.get(id)
        if (entry === undefined) return
        running.delete(id)
        headers = headersOf(running.values())
        await close(entry)
        entry.routes.length = 0
        entry.hooks.length = 0
        entry.jobs.clear()
        entry.events.clear()
        entry.beforeHooks.length = 0
        entry.transformers.clear()
        entry.services.clear()
        entry.implementations.clear()
        entry.itemTypes.clear()
        entry.search = undefined
        entry.ranker = undefined
        entry.availability = undefined
        entry.signIn = undefined
      }

      /**
       * Loads a component and runs its `register`: its package unpacked, its server module
       * imported (time limited), and the handlers it registers recorded. Nothing of it runs yet.
       */
      const load = async (component: ComponentToRun): Promise<Loaded> => {
        // A package installed under the first manifest format: its code expects the old host.
        if ((component.manifest.manifestVersion as number) !== 2) {
          throw new Error(
            "Its manifest is version 1, which is no longer supported; install its version 2 package",
          )
        }
        // The stored package may predate an upgrade of the server it no longer fits.
        const version = parseVersion(options.version)
        const range = parseRange(component.manifest.engines.audit)
        if (version === null || range === null || !satisfies(version, range)) {
          throw new Error(
            `It needs audit ${component.manifest.engines.audit}; this server is ${options.version}`,
          )
        }
        const dir = await unpack(component)
        const base: HostEntry = {
          id: component.id,
          version: component.version,
          manifest: component.manifest,
          phase: "register",
          closed: false,
          ...emptyRegistrations(),
        }
        const entry: Running = Object.assign(base, {
          sha256: component.sha256,
          dir,
          host: undefined as unknown as ServerHost,
          runs: new Set<AbortController>(),
          release: () => undefined,
          stop: undefined,
          removers: [],
        })
        Object.assign(entry, { host: buildHost(hostContext, entry) })
        if (component.manifest.server === undefined) return { entry, server: undefined }
        entry.release = hold()
        try {
          const module = (await withTimeout(
            // Runtime-selected by design: the installed package's own server bundle.
            () => import(join(dir, component.manifest.server!)),
            limits.activateMs,
            "Loading the server module",
          )) as { readonly default?: ComponentServer }
          const server = module.default
          if (
            typeof server !== "object" ||
            server === null ||
            (server.register !== undefined && typeof server.register !== "function") ||
            (server.activate !== undefined && typeof server.activate !== "function")
          ) {
            throw new Error(
              "The server module must default-export defineComponent({ register, activate })",
            )
          }
          // Registration is synchronous and does no I/O: the host refuses I/O until `activate`.
          const registered = server.register?.(entry.host) as unknown
          if (registered instanceof Promise) {
            void registered.catch(() => undefined)
            throw new Error("register must not be async; start work in activate")
          }
          return { entry, server }
        } catch (error) {
          entry.closed = true
          entry.release()
          throw error
        }
      }

      /**
       * What core keeps of a component while it runs: its item types, notification kinds,
       * permissions and roles in the registries (written as the system, a no-op when unchanged),
       * its item resolvers, and its declared schedules.
       */
      const registerInCore = async (entry: Running) => {
        const contributes = entry.manifest.contributes ?? {}
        await runEffect(
          Effect.gen(function* () {
            const transactions = yield* Transactions
            yield* transactions.withTransaction(
              Effect.gen(function* () {
                yield* registerComponentItemTypes(
                  entry.id,
                  (contributes.itemTypes ?? []).map((type) => ({
                    name: type.name,
                    bare: type.bare ?? false,
                    container: type.container ?? false,
                    linkable: type.linkable ?? true,
                    searchable: type.searchable ?? false,
                  })),
                )
                yield* registerComponentNotificationKinds(
                  entry.id,
                  (contributes.notifications ?? []).map((kind) => ({
                    kind: kind.kind,
                    bare: kind.bare ?? false,
                  })),
                )
              }),
            )
            yield* registerComponentAccess.execute({
              componentId: entry.id,
              permissions: (contributes.permissions ?? []).map((permission) => ({
                name: permission.name,
                scope: permission.scope,
                grantable: permission.grantable,
                defaultRoles: permission.defaultRoles,
                title: localized(permission.title),
                description: localized(permission.description ?? permission.title),
              })),
              roles: (contributes.roles ?? []).map((role) => ({
                name: role.name,
                title: localized(role.title),
                description: localized(role.description ?? role.title),
                permissions: role.permissions,
              })),
            })
            for (const job of declaredSchedule(entry)) {
              yield* jobs.schedule(
                componentJob,
                job.schedule,
                { component: entry.id, job: job.name, data: null, scheduled: true },
                { key: componentScheduleKey(entry.id, job.name), group: entry.id },
              )
            }
          }).pipe(
            Effect.provideService(CurrentActor, {
              _tag: "system",
              reason: `component:${entry.id}`,
            }),
          ),
        )
        for (const [name, impl] of entry.itemTypes) {
          const type = storedItemType(entry.manifest, name)
          const resolver: ItemResolver = {
            types: [type as never],
            // A resolver that fails or is slow gives no route: the item shows as a plain title.
            routes: (ids) =>
              Effect.promise(() =>
                withTimeout(() => impl.routes(ids), limits.resolveMs, `${type} routes`).then(
                  (routes) =>
                    routes
                      .filter((route) => ids.includes(route.id as EntityId))
                      .map((route) => ({
                        id: route.id as EntityId,
                        // Paths below the component's own pages.
                        href:
                          route.href === null
                            ? null
                            : `/x/${entry.id}${route.href.startsWith("/") ? "" : "/"}${route.href}`,
                        title: route.title ?? null,
                        projectSlug: null,
                        number: null,
                        channelId: null,
                        startsAt: validDate(route.startsAt),
                      })),
                  (error: unknown) => {
                    // A call that was already under way when it stopped is not its fault.
                    if (!entry.closed) {
                      log(entry.id, "warn", `Item routes for ${type} failed`, messageOf(error))
                    }
                    return []
                  },
                ),
              ),
            ...(impl.index === undefined
              ? {}
              : {
                  index: (ids: ReadonlyArray<EntityId>) =>
                    Effect.promise(() =>
                      withTimeout(() => impl.index!(ids), limits.resolveMs, `${type} index`).then(
                        (items) =>
                          items
                            .filter((item) => ids.includes(item.id as EntityId))
                            .map((item) => ({
                              id: item.id as EntityId,
                              title: String(item.title),
                              text: String(item.text),
                              content: item.content ?? null,
                            })),
                        (error: unknown) => {
                          if (!entry.closed) {
                            log(entry.id, "warn", `Item index for ${type} failed`, messageOf(error))
                          }
                          return []
                        },
                      ),
                    ),
                }),
            ...(impl.named === undefined
              ? {}
              : {
                  // A lookup that fails or is slow names nothing: the link stays unresolved.
                  named: (_type: EntityType, names: ReadonlyArray<string>) =>
                    Effect.promise(() =>
                      withTimeout(() => impl.named!(names), limits.resolveMs, `${type} names`).then(
                        (items) =>
                          items.map((item) => ({
                            id: String(item.id) as EntityId,
                            name: String(item.name),
                            title: String(item.title),
                          })),
                        (error: unknown) => {
                          if (!entry.closed) {
                            log(entry.id, "warn", `Item names for ${type} failed`, messageOf(error))
                          }
                          return []
                        },
                      ),
                    ),
                }),
            ...(impl.namedByTitle === true && impl.named !== undefined
              ? { namedByTitle: [type as EntityType] }
              : {}),
          }
          entry.removers.push(await runEffect(resolvers.register(resolver)))
        }
      }

      /**
       * Its link providers, in the directory core asks: each call time limited (aborted at the
       * limit) and caught, its answers checked and cut to what the interface can show. A call
       * that fails or passes its limit answers nothing, so its keys are hidden and not cached.
       */
      const registerLinks = async (entry: Running) => {
        for (const [linkId, linkProvider] of entry.links) {
          const declared = entry.manifest.contributes?.links?.find((link) => link.id === linkId)
          const patterns = (declared?.patterns ?? []).map((pattern) => {
            try {
              return new URLPattern(pattern)
            } catch {
              throw new Error(`Link ${linkId} has a pattern that is not a URLPattern: ${pattern}`)
            }
          })
          const what = `${entry.id}:${linkId}`
          const call = async <A>(
            name: string,
            ms: number,
            work: (signal: AbortSignal) => Promise<A>,
          ) => {
            const controller = new AbortController()
            try {
              return await withTimeout(() => work(controller.signal), ms, `${what} ${name}`)
            } catch (error) {
              controller.abort()
              if (!entry.closed)
                log(entry.id, "warn", `Link ${name} for ${what} failed`, messageOf(error))
              return undefined
            }
          }
          const cards = (raw: unknown) => {
            const card = normalizeCard(raw, (url) => url)
            return card === null
              ? Effect.succeed(null)
              : proxiedCard(card).pipe(Effect.provideService(Secrets, secrets))
          }
          const answer = (local: string, raw: LinkResolution) =>
            Effect.gen(function* () {
              const maxAgeMs =
                Math.min(
                  Math.max(Number(raw.state === "connect" ? 0 : (raw.maxAgeSeconds ?? 60)), 0),
                  86_400,
                ) * 1000
              const resource =
                raw.state !== "connect" &&
                typeof raw.resource === "string" &&
                raw.resource.length <= 300
                  ? `${what}:${raw.resource}`
                  : null
              if (raw.state === "visible") {
                const card = yield* cards(raw.card)
                if (card === null) return undefined
                return {
                  state: "visible" as const,
                  card,
                  resource: resource ?? `${what}:${local}`,
                  maxAgeMs: Number.isNaN(maxAgeMs) ? 0 : maxAgeMs,
                }
              }
              if (raw.state === "hidden") {
                return {
                  state: "hidden" as const,
                  resource,
                  maxAgeMs: Number.isNaN(maxAgeMs) ? 0 : maxAgeMs,
                }
              }
              if (
                raw.state === "connect" &&
                typeof raw.path === "string" &&
                raw.path.startsWith("/")
              ) {
                return {
                  state: "connect" as const,
                  label: linkText(raw.label, 100) ?? "",
                  path: `/x/${entry.id}${raw.path.slice(0, 500)}`,
                }
              }
              return undefined
            })
          const remove = await runEffect(
            links.register({
              componentId: entry.id,
              linkId,
              patterns,
              parse: (url) => {
                try {
                  const local = linkProvider.parse(url)
                  return typeof local === "string" ? local : null
                } catch (error) {
                  log(entry.id, "warn", `Link parse for ${what} failed`, messageOf(error))
                  return null
                }
              },
              resolve: (locals, userId) =>
                Effect.gen(function* () {
                  const raw = yield* Effect.promise(() =>
                    call("resolve", limits.resolveMs, (signal) =>
                      linkProvider.resolve(locals, userId, signal),
                    ),
                  )
                  const answers = new Map<string, LinkAnswer>()
                  if (typeof raw !== "object" || raw === null) return answers
                  for (const local of locals) {
                    const one = (raw as Record<string, LinkResolution | undefined>)[local]
                    if (typeof one !== "object" || one === null) continue
                    const checked = yield* answer(local, one)
                    if (checked !== undefined) answers.set(local, checked)
                  }
                  return answers
                }),
              ...(linkProvider.search === undefined
                ? {}
                : {
                    search: (userId, query, limit) =>
                      Effect.gen(function* () {
                        const found = yield* Effect.promise(() =>
                          call("search", limits.searchMs, (signal) =>
                            linkProvider.search!(userId, query, limit, signal),
                          ),
                        )
                        if (!Array.isArray(found)) return []
                        const results: Array<{ url: string; card: CachedLinkCard }> = []
                        for (const item of found.slice(0, limit)) {
                          const card = yield* cards(item?.card)
                          if (card !== null && typeof item.url === "string") {
                            results.push({ url: item.url, card })
                          }
                        }
                        return results
                      }),
                  }),
            }),
          )
          entry.removers.push(remove)
        }
      }

      /** Runs `activate` and checks what the component registered against its manifest. */
      const start = async (entry: Running, server: ComponentServer | undefined) => {
        entry.phase = "active"
        const activateServer = server?.activate
        if (activateServer !== undefined) {
          const pending = Promise.resolve().then(() => activateServer(entry.host))
          try {
            const stop = await withTimeout(() => pending, limits.activateMs, "activate")
            entry.stop = typeof stop === "function" ? stop : undefined
          } catch (error) {
            if (error instanceof TimedOut) {
              // Its code is still running: it stays held until the late stop function returns.
              const release = entry.release
              entry.release = () => undefined
              void pending
                .then(
                  (late) => (typeof late === "function" ? callStop(entry.id, late) : undefined),
                  () => undefined,
                )
                .finally(release)
            }
            throw error
          }
        }
        const problems = contributionProblems(entry.manifest, {
          itemTypes: [...entry.itemTypes.keys()],
          links: [...entry.links.keys()],
          hooks: entry.beforeHooks.map((hook) => hook.name),
          transformers: [...entry.transformers.keys()],
          jobs: [...entry.jobs.keys()],
          events: [...entry.events].flatMap(([type, handlers]) =>
            handlers.map((handler) => ({ type, durable: handler.durable })),
          ),
          services: [...entry.services.keys()],
          implementations: [...entry.implementations.keys()],
          cli: [...entry.cli.keys()],
          seed: entry.seeds.length > 0,
          ranker: entry.ranker !== undefined,
          search: entry.search !== undefined,
          signIn: entry.signIn !== undefined,
          hookPaths: entry.hooks.map((hook) => `/${hook.segments.join("/")}`),
        })
        if (problems.length > 0) {
          throw new Error(`Its code does not match its manifest: it ${problems.join("; it ")}`)
        }
        entry.phase = "running"
        // Its sign-in provider, under its id, until it stops; an id taken (`builtin`) refuses it.
        if (entry.signIn !== undefined) {
          await runEffect(
            authProviders.register(
              componentAuthProvider({
                componentId: entry.id,
                definition: entry.signIn,
                url: config.url,
                secrets,
                timeoutMs: limits.authMs,
                closed: () => entry.closed,
                warn: (message, details) => log(entry.id, "warn", message, details),
              }),
            ),
          )
          entry.removers.push(authProviders.unregister(entry.id))
        }
      }

      /**
       * Jobs parked while the component was not running are due again; delayed ones keep their
       * time.
       */
      const releaseParked = (id: string) =>
        sql`
          update pgboss.job set start_after = now()
          where name = ${componentJob.name} and state = 'created'
            and data->>'component' = ${id} and data->>'parked' = 'true'
            and start_after > now()`

      /** The manifests of the components installed but not running here, for blocked reasons. */
      const waiting = async () =>
        (await runEffect(store.list()))
          .filter((row) => row.status !== "uninstalled" && !running.has(row.id))
          .map((row) => row.manifest)

      /** Loads, registers and starts one component, or leaves nothing of it running. */
      const startOne = async (
        component: ComponentToRun,
        loaded?: Loaded,
      ): Promise<ActivationOutcome> => {
        const blocked = missingRequirement(
          component.manifest,
          [...running.values()].map((entry) => entry.manifest),
          await waiting(),
        )
        if (blocked !== null) {
          if (loaded !== undefined) await close(loaded.entry)
          return { _tag: "Blocked", message: blocked }
        }
        const taken = claimedElsewhere(component.manifest)
        if (taken !== null) {
          if (loaded !== undefined) await close(loaded.entry)
          throw new Error(taken)
        }
        await deactivate(component.id)
        const { entry, server } = loaded ?? (await load(component))
        try {
          await registerInCore(entry)
          await start(entry, server)
          await registerLinks(entry)
        } catch (error) {
          await close(entry)
          throw error
        }
        if (disposed) {
          // The server stopped while this one was starting.
          await close(entry)
          return { _tag: "Running" }
        }
        running.set(component.id, entry)
        headers = headersOf(running.values())
        // Only once it counts as running: a job the worker finds before then is parked, and the
        // worker releases its copy itself when it sees the component running by the time it parked.
        try {
          await runEffect(releaseParked(entry.id))
        } catch (error) {
          await deactivate(component.id)
          throw error
        }
        // What it missed while it was stopped, blocked or not yet installed.
        if (options.worker !== false) drain(entry)
        return { _tag: "Running" }
      }

      /**
       * Runs `work` on a component loaded and registered in core but not activated, then closes
       * it: its operator commands and demo data, which must not start its background work. The
       * providers of the services it requires, and theirs in turn, are loaded the same way where
       * they are not running, so it can call them.
       */
      const withLoaded = async (
        component: ComponentToRun,
        work: (entry: Running) => Promise<void>,
      ) => {
        const wanted = (await runEffect(store.list())).filter(
          (row) => row.status === "enabled" || row.status === "failed" || row.status === "blocked",
        )
        const borrowed: Array<Running> = []
        const lend = async (manifest: ComponentToRun["manifest"]) => {
          for (const service of Object.keys(manifest.requires ?? {})) {
            if (provider(service) !== undefined) continue
            const row = wanted.find((candidate) => candidate.manifest.provides?.[service])
            if (row === undefined || row.id === component.id || lent.has(row.id)) continue
            const { entry } = await load(row)
            entry.phase = "active"
            lent.set(row.id, entry)
            borrowed.push(entry)
            await lend(row.manifest)
          }
        }
        try {
          await lend(component.manifest)
          const { entry } = await load(component)
          try {
            await registerInCore(entry)
            entry.phase = "active"
            await work(entry)
          } finally {
            await close(entry)
          }
        } finally {
          for (const entry of borrowed) {
            lent.delete(entry.id)
            await close(entry)
          }
        }
      }

      /**
       * Every component's `register` first, then `activate` providers before their dependants. A
       * requirement no component of the set (nor a running one) can meet blocks the component; a
       * provider that fails to start blocks those requiring it.
       */
      const startAll = async (
        components: ReadonlyArray<ComponentToRun>,
      ): Promise<ReadonlyArray<StartResult>> => {
        const results: Array<StartResult> = []
        const loaded = new Map<string, Loaded>()
        for (const component of components) {
          try {
            loaded.set(component.id, await load(component))
          } catch (error) {
            results.push({ id: component.id, outcome: "failed", message: messageOf(error) })
          }
        }
        let pending = components.filter((component) => loaded.has(component.id))
        // Providers first: each round starts every component whose requirements now run.
        while (pending.length > 0) {
          const ready = pending.filter(
            (component) =>
              missingRequirement(
                component.manifest,
                [...running.values()].map((e) => e.manifest),
              ) === null,
          )
          if (ready.length === 0) break
          for (const component of ready) {
            try {
              const outcome = await startOne(component, loaded.get(component.id))
              results.push({
                id: component.id,
                outcome: outcome._tag === "Running" ? "running" : "blocked",
                message: outcome._tag === "Running" ? "" : outcome.message,
              })
            } catch (error) {
              results.push({ id: component.id, outcome: "failed", message: messageOf(error) })
            }
          }
          pending = pending.filter((component) => !ready.includes(component))
        }
        const notRunning = pending.length === 0 ? [] : await waiting()
        for (const component of pending) {
          const entry = loaded.get(component.id)
          if (entry !== undefined) await close(entry.entry)
          results.push({
            id: component.id,
            outcome: "blocked",
            message:
              missingRequirement(
                component.manifest,
                [...running.values()].map((e) => e.manifest),
                notRunning,
              ) ?? "It requires a service that did not start",
          })
        }
        return results
      }

      /**
       * Runs one job. At its time limit, or when the component stops, its signal is aborted; the
       * run still holds the component's job slot until it settles, so a retry cannot run beside
       * it. One that has not settled `jobOverrunMs` later is left behind: logged and noted.
       */
      const runJob = async (entry: Running, name: string, handler: JobHandler, data: unknown) => {
        const controller = new AbortController()
        entry.runs.add(controller)
        const pending = Promise.resolve().then(() =>
          handler.run(data, { signal: controller.signal }),
        )
        try {
          return await withTimeout(() => pending, handler.ms, `job ${name}`)
        } catch (error) {
          if (!(error instanceof TimedOut)) throw error
          controller.abort(error)
          const settled = await withTimeout(() => pending, limits.jobOverrunMs, "").then(
            () => true,
            (late: unknown) => !(late instanceof TimedOut),
          )
          if (!settled) {
            const message = `Job ${name} kept running ${limits.jobOverrunMs} ms past its ${handler.ms} ms limit after it was told to stop`
            log(entry.id, "error", message)
            await runEffect(store.setStatus(entry.id, "enabled", message)).catch(() => undefined)
          }
          throw error
        } finally {
          entry.runs.delete(controller)
        }
      }

      /** A domain event as a component sees it. */
      const delivered = (id: string, event: DomainEvent): ComponentEvent<never> => {
        const { _tag, entityId, projectId, actorId, ...rest } = event
        const data = event._tag === "ComponentEmitted" ? event.data : rest
        return {
          id,
          type: eventType(event),
          entityId,
          projectId,
          actorId,
          data: data as never,
        }
      }

      const delivery = { ...defaultDeliveryPolicy, ...options.delivery }
      const queue = deliveries(sql, delivery)
      /** Components whose queue this instance is going through, and those asked to look again. */
      const draining = new Set<Running>()
      const drainAgain = new Set<Running>()

      /**
       * Hands the component its next deliverable event, under a lease renewed while its handlers
       * run; `false` when none is due. A handler still running past its limit keeps the lease
       * until it settles (as a job keeps its slot), so the event is never handled twice at once.
       */
      const deliverNext = async (entry: Running) => {
        const token = randomUUID()
        const claimed: Delivery | undefined = await runEffect(queue.claim(entry.id, token))
        if (claimed === undefined) return false
        const renewal = setInterval(() => {
          void runEffect(queue.renew(claimed, token)).then(
            (held) => {
              if (!held) log(entry.id, "warn", `Lost the lease on a ${claimed.type} event`)
            },
            () => undefined,
          )
        }, delivery.leaseMs / 3)
        try {
          const handlers = (entry.events.get(claimed.type) ?? []).filter(
            (handler) => handler.durable,
          )
          await runJob(
            entry,
            `${claimed.type} handler`,
            {
              run: async () => {
                const event = delivered(claimed.eventId, claimed.event)
                for (const { handler } of handlers) await handler(event)
              },
              ms: limits.eventMs,
            },
            undefined,
          )
          await runEffect(queue.settle(claimed, token))
        } catch (error) {
          if (running.get(entry.id) !== entry) {
            // Stopped while handling it (disabled, updated): not the event's fault.
            await runEffect(queue.release(claimed, token))
            return false
          }
          const message = messageOf(error)
          log(entry.id, "error", `Component ${claimed.type} handler failed`, message)
          if (await runEffect(queue.fail(claimed, token, message))) {
            const note = `A ${claimed.type} event failed ${claimed.attempts} times and waits for the owner to retry it: ${message}`
            log(entry.id, "error", note)
            await runEffect(store.setStatus(entry.id as ComponentId, "enabled", note)).catch(
              () => undefined,
            )
          }
        } finally {
          clearInterval(renewal)
        }
        return true
      }

      /**
       * Goes through a running component's queue until nothing is due, one event at a time, so a
       * slow or failing component holds up only itself. Asked while it already does, it looks once
       * more when done.
       */
      const drain = (entry: Running) => {
        if (![...entry.events.values()].some((list) => list.some((handler) => handler.durable)))
          return
        if (draining.has(entry)) {
          drainAgain.add(entry)
          return
        }
        draining.add(entry)
        const live = () => running.get(entry.id) === entry
        void (async () => {
          do {
            drainAgain.delete(entry)
            while (live() && (await deliverNext(entry))) {
              // Each pass delivers or fails one event.
            }
          } while (live() && drainAgain.has(entry))
        })()
          .catch((error: unknown) =>
            log(entry.id, "error", "Delivering durable events failed", messageOf(error)),
          )
          .finally(() => {
            draining.delete(entry)
            drainAgain.delete(entry)
          })
      }

      const dispatch = async (
        entry: Running,
        routes: ReadonlyArray<Route>,
        path: string,
        request: Request,
        member:
          | { readonly user: ComponentUserRequest["user"]; readonly access: MemberRequestAccess }
          | undefined,
      ): Promise<Response | undefined> => {
        const found = match(routes, request.method, path)
        if (found === undefined) return undefined
        const limited = limitBody(request, found.route.maxBodyBytes)
        if (limited === "too-large") return new Response(null, { status: 413 })
        const input: ComponentRequest = {
          request: limited.request,
          params: found.params,
          query: new URL(request.url).searchParams,
        }
        try {
          const response = await withTimeout(
            () =>
              (
                found.route.handler as (
                  request: ComponentRequest | ComponentUserRequest,
                ) => Promise<Response>
              )(
                member === undefined
                  ? input
                  : {
                      ...input,
                      user: member.user,
                      person: makePerson(entry.id, member.user.id, false, {
                        signal: member.access.signal,
                      }),
                      signal: member.access.signal,
                      endWhenUnreadable: member.access.endWhenUnreadable,
                    },
              ),
            limits.routeMs,
            `${request.method} ${path}`,
          )
          if (limited.overflowed()) return new Response(null, { status: 413 })
          if (!(response instanceof Response))
            throw new Error("The handler did not return a Response")
          return response
        } catch (error) {
          if (limited.overflowed()) return new Response(null, { status: 413 })
          log(
            entry.id,
            "error",
            `Component handler ${request.method} ${path} failed`,
            messageOf(error),
          )
          return new Response(null, { status: error instanceof TimedOut ? 504 : 500 })
        }
      }

      const gateway: ComponentGatewayShape = {
        route: async (id, path, request, userId, access) => {
          const entry = running.get(id)
          if (entry === undefined) return undefined
          const member = await runEffect(findMember(userId))
          if (member === null) return new Response(null, { status: 403 })
          return dispatch(entry, entry.routes, path, request, { user: member, access })
        },
        hook: async (id, path, request) => {
          const entry = running.get(id)
          return entry === undefined
            ? undefined
            : dispatch(entry, entry.hooks, path, request, undefined)
        },
        alias: async (path, request) => {
          for (const entry of running.values()) {
            const aliases = (entry.manifest.contributes?.aliases ?? []).map((alias) =>
              compile("GET", alias.path, (() => undefined) as never, undefined, "hook"),
            )
            if (match(aliases, "GET", path) === undefined) continue
            return dispatch(entry, entry.hooks, path, request, undefined)
          }
          return undefined
        },
        asset: (id, sha256, file) => {
          const entry = running.get(id)
          if (entry === undefined || entry.sha256 !== sha256) return undefined
          if (
            file !== entry.manifest.web &&
            file !== entry.manifest.style &&
            !isWebChunk(entry.manifest.web, file)
          ) {
            return undefined
          }
          if (!existsSync(join(entry.dir, file))) return undefined
          const contentType = CONTENT_TYPES[file.slice(file.lastIndexOf(".") + 1)]
          if (contentType === undefined) return undefined
          return { body: Bun.file(join(entry.dir, file)), contentType }
        },
        headers: () => headers,
      }

      /** Running components' before-hooks, in order of priority then component id. */
      const beforeHooks = (name: string) =>
        [...running.values()]
          .filter((entry) => !entry.closed)
          .flatMap((entry) =>
            entry.beforeHooks.filter((hook) => hook.name === name).map((hook) => ({ entry, hook })),
          )
          .toSorted(
            (a, b) =>
              a.hook.priority - b.hook.priority ||
              (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
          )

      const hooksShape: ComponentHooksShape = {
        before: (name, input, call) =>
          Effect.tryPromise({
            try: async () => {
              const fields = HOOK_FIELDS[name] ?? []
              let current: Record<string, unknown> = { ...input }
              for (const { entry, hook } of beforeHooks(name)) {
                const controller = new AbortController()
                let answer: unknown
                try {
                  answer = await withTimeout(
                    () =>
                      (hook.handler as (input: unknown, context: unknown) => Promise<unknown>)(
                        { ...current },
                        { userId: call.userId, signal: controller.signal },
                      ),
                    limits.hookMs,
                    `${name} hook`,
                  )
                } catch (error) {
                  controller.abort(error)
                  log(entry.id, "warn", `Hook ${name} failed`, messageOf(error))
                  if (hookFailurePolicy(name) === "refuse") {
                    throw new ValidationError({
                      message: `${entry.manifest.name} could not check this change, so it was not made`,
                    })
                  }
                  continue
                }
                if (typeof answer !== "object" || answer === null) {
                  log(entry.id, "warn", `Hook ${name} answered something other than an object`)
                  if (hookFailurePolicy(name) === "refuse") {
                    throw new ValidationError({
                      message: `${entry.manifest.name} could not check this change, so it was not made`,
                    })
                  }
                  continue
                }
                if ("reject" in answer && typeof answer.reject === "string") {
                  throw new ValidationError({ message: answer.reject.slice(0, 500) })
                }
                // Only the editable fields, of the kind they had: ids and the rest stay.
                for (const field of fields) {
                  if (!(field in answer)) continue
                  const value = (answer as Record<string, unknown>)[field]
                  if (
                    typeof value === typeof current[field] ||
                    (value === null && current[field] === null)
                  ) {
                    current = { ...current, [field]: value }
                  }
                }
              }
              return Object.fromEntries(fields.map((field) => [field, current[field]])) as never
            },
            catch: (error) =>
              error instanceof ValidationError
                ? error
                : new ValidationError({ message: messageOf(error) }),
          }),
        transform: (name, value, call) =>
          Effect.promise(async () => {
            let current = value
            for (const entry of running.values()) {
              const transformer = entry.transformers.get(name)
              if (transformer === undefined || entry.closed) continue
              const controller = new AbortController()
              current = await withTimeout(
                () =>
                  (transformer as (value: unknown, context: unknown) => Promise<typeof current>)(
                    current,
                    { userId: call.userId, signal: controller.signal },
                  ),
                limits.hookMs,
                `${name} transformer`,
              ).catch((error: unknown) => {
                controller.abort(error)
                log(entry.id, "warn", `Transformer ${name} failed`, messageOf(error))
                return current
              })
            }
            return current
          }),
      }

      // Unpacked packages no wanted-running component uses (old versions, uninstalled ones,
      // staging folders a crash left) are removed at start; nothing imports them any more. A new
      // staging folder is another server's, starting at the same moment on the same DATA_DIR.
      const wanted = new Set(
        (yield* store.list())
          .filter(
            (row) =>
              row.status === "enabled" || row.status === "failed" || row.status === "blocked",
          )
          .map((row) => row.sha256),
      )
      yield* Effect.promise(async () => {
        const entries = await readdir(cacheRoot).catch((): Array<string> => [])
        const abandoned = Date.now() - STAGING_MS
        await Promise.all(
          entries.map(async (entry) => {
            if (wanted.has(entry)) return
            const path = join(cacheRoot, entry)
            const made = entry.endsWith(".tmp")
              ? await stat(path).then(
                  (found) => found.mtimeMs,
                  () => 0,
                )
              : 0
            if (made < abandoned) await rm(path, { recursive: true, force: true })
          }),
        )
      })

      // Events: each running component's best-effort handlers for the event's type, after commit.
      // Durable handlers get theirs from the outbox instead.
      if (options.worker !== false) {
        const events = yield* bus.subscribe
        yield* events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              const type = eventType(event)
              const handed = delivered(randomUUID(), event)
              for (const entry of running.values()) {
                for (const { handler, durable } of entry.events.get(type) ?? []) {
                  // Its row committed with the change: look now rather than at the next poll.
                  if (durable) {
                    drain(entry)
                    continue
                  }
                  void withTimeout(() => handler(handed), limits.eventMs, `${type} handler`).catch(
                    (error: unknown) =>
                      log(entry.id, "error", `Component ${type} handler failed`, messageOf(error)),
                  )
                }
              }
            }),
          ),
          Effect.forkScoped,
        )

        // Jobs: one queue for every component, run a few at a time with at most one per component,
        // so a slow component holds up only itself. A job of a component not running here is put
        // back for later, unless a schedule sent it: the schedule sends the next one.
        yield* jobs.work(
          componentJob,
          (payload, run) =>
            Effect.gen(function* () {
              const entry = running.get(payload.component)
              if (entry === undefined) {
                if (payload.scheduled === true) return
                const row = yield* store.find(payload.component as ComponentId)
                if (row === undefined || row.status === "uninstalled") return
                // The copy's id comes from this job's, so if the process dies before this job is
                // marked done, its retry parks under the same id and adds nothing.
                yield* jobs.enqueue(
                  componentJob,
                  { ...payload, parked: true },
                  {
                    startAfter: new Date(Date.now() + PARK_MS),
                    group: payload.component,
                    id: parkedId(run.id),
                    ...(run.singletonKey === undefined ? {} : { singletonKey: run.singletonKey }),
                  },
                )
                // It started meanwhile, and may have released what was parked before this copy.
                if (running.has(payload.component)) yield* releaseParked(payload.component)
                return
              }
              const handler = entry.jobs.get(payload.job)
              if (handler === undefined) {
                return yield* new ComponentCodeFailed({
                  message: `${payload.component} has no handler for job ${payload.job}`,
                })
              }
              yield* Effect.tryPromise({
                try: () => runJob(entry, payload.job, handler, payload.data),
                catch: (error) => {
                  log(entry.id, "error", `Component job ${payload.job} failed`, messageOf(error))
                  return codeFailed(error)
                },
              })
            }),
          { concurrency: JOB_CONCURRENCY, perGroup: 1 },
        )

        // Events committed on other instances, retries come due, and leases of crashed instances.
        // Jobs whose instance died are put back here as well, rather than after pg-boss's expiry.
        const poll = setInterval(() => {
          for (const entry of running.values()) drain(entry)
          void runEffect(jobs.reclaim(componentJob)).catch((error: unknown) =>
            log("jobs", "error", "Reclaiming component jobs failed", messageOf(error)),
          )
        }, delivery.pollMs)
        yield* Effect.addFinalizer(() => Effect.sync(() => clearInterval(poll)))
      }

      yield* Effect.addFinalizer(() =>
        Effect.promise(() => {
          disposed = true
          return Promise.all([...running.keys()].map(deactivate))
        }),
      )

      const activationFailed = (error: unknown) =>
        new ComponentActivationFailed({ message: messageOf(error) })

      const runtime = ComponentRuntime.of({
        version: options.version,
        activate: (component) =>
          Effect.tryPromise({ try: () => startOne(component), catch: activationFailed }),
        startAll: (components) => Effect.promise(() => startAll(components)),
        runCommand: (component, name, args, print) =>
          Effect.tryPromise({
            try: () =>
              withLoaded(component, async (entry) => {
                const command = entry.cli.get(name)
                if (command === undefined) throw new Error(`${component.id} has no command ${name}`)
                await command(args, { print })
              }),
            catch: activationFailed,
          }),
        seed: (components, ownerId) =>
          Effect.promise(async () => {
            for (const component of components) {
              if (component.manifest.contributes?.seed !== true) continue
              // The owner's handle ends with the seeding, whatever the component keeps of it.
              const seeding = new AbortController()
              await withLoaded(component, async (entry) => {
                const owner = makePerson(entry.id, ownerId, false, { signal: seeding.signal })
                for (const seed of entry.seeds) await seed(owner)
              })
                .catch((error: unknown) =>
                  log(component.id, "error", "Demo data failed", messageOf(error)),
                )
                .finally(() => seeding.abort())
            }
          }),
        deactivate: (id) => Effect.promise(() => deactivate(id)),
        retire: (id, { dropJobs }) =>
          Effect.gen(function* () {
            for (const key of yield* jobs.scheduleKeys(componentJob)) {
              if (key.startsWith(`${id}/`)) yield* jobs.unschedule(componentJob, key)
            }
            if (dropJobs) {
              yield* sql`
                delete from pgboss.job
                where name = ${componentJob.name} and state in ('created', 'retry')
                  and data->>'component' = ${id}`.pipe(Effect.orDie)
            }
          }),
        active: () =>
          Effect.sync(() =>
            [...running.values()].map(({ id, version, manifest, sha256 }): ActiveComponent => ({
              id,
              version,
              manifest,
              sha256,
            })),
          ),
        search: (input) =>
          Effect.promise(async () => {
            const groups = await Promise.all(
              [...running.values()].map(async (entry): Promise<ComponentSearchGroup | null> => {
                const search = entry.search
                const title = entry.manifest.contributes?.search?.title
                if (search === undefined || title === undefined) return null
                try {
                  const hits = await withTimeout(
                    () =>
                      search({
                        userId: input.userId as UserId,
                        text: input.text,
                        limit: input.limit,
                      }),
                    limits.searchMs,
                    "search",
                  )
                  return {
                    componentId: entry.id,
                    title,
                    hits: hits.slice(0, input.limit).map((hit) => ({
                      id: String(hit.id),
                      title: String(hit.title),
                      snippet: String(hit.snippet),
                      path: String(hit.path),
                      updatedAt:
                        hit.updatedAt instanceof Date ? hit.updatedAt : new Date(hit.updatedAt),
                    })),
                  }
                } catch (error) {
                  log(entry.id, "warn", "Component search failed", messageOf(error))
                  return null
                }
              }),
            )
            return groups.filter((group): group is ComponentSearchGroup => group !== null)
          }),
        availability: (userId) =>
          Effect.promise(async () => {
            const answers = new Map<string, unknown>()
            await Promise.all(
              [...running.values()].map(async (entry) => {
                const availability = entry.availability
                if (availability === undefined) return
                try {
                  const answer = await withTimeout(
                    () => availability(userId),
                    limits.searchMs,
                    "availability",
                  )
                  // Only what JSON keeps: a component's own objects (dates, classes) as text.
                  answers.set(entry.id, JSON.parse(JSON.stringify(answer ?? null)))
                } catch (error) {
                  log(entry.id, "warn", "Component availability failed", messageOf(error))
                }
              }),
            )
            return answers
          }),
      })
      // One ranker for every running component that ranks: core fuses each of their rankings.
      const rankers: Ranker = {
        rank: (input) =>
          Effect.promise(async () => {
            const userId = input.userId
            if (userId === null) return []
            const rankings = await Promise.all(
              [...running.values()].map(async (entry) => {
                const ranker = entry.ranker
                if (ranker === undefined || entry.closed) return []
                try {
                  const ranked = await withTimeout(
                    () => ranker({ userId, text: input.text, limit: input.limit }),
                    limits.searchMs,
                    "ranker",
                  )
                  return ranked
                    .slice(0, input.limit)
                    .map((item) => ({ itemId: String(item.itemId), score: Number(item.score) }))
                    .toSorted((a, b) => b.score - a.score)
                    .map((item) => item.itemId)
                } catch (error) {
                  log(entry.id, "warn", "Component ranker failed", messageOf(error))
                  return []
                }
              }),
            )
            return rankings.filter((ranking) => ranking.length > 0)
          }),
      }
      const unregisterRankers = yield* (yield* Contributions).register(
        "rankers",
        "components",
        rankers,
      )
      yield* Effect.addFinalizer(() => unregisterRankers)
      // The sections running components add to a person's export (`host.people.exports`). What
      // they keep for the person is deleted from their declared tables (`personalData`), so
      // nothing is erased here.
      const unregisterExports = yield* (yield* Contributions).register(
        "personalData",
        "components",
        {
          erase: () => Effect.void,
          export: (_viewer, userId) =>
            Effect.promise(async () => {
              const sections: Record<string, unknown> = {}
              for (const entry of running.values()) {
                for (const handler of entry.exports) {
                  if (entry.closed) continue
                  try {
                    const answer = await withTimeout(
                      () => handler(userId),
                      limits.routeMs,
                      "personal export",
                    )
                    // Plain JSON only: dates become text.
                    const json = JSON.parse(JSON.stringify(answer)) as unknown
                    if (typeof json !== "object" || json === null || Array.isArray(json)) {
                      throw new Error("A personal export answers a JSON object")
                    }
                    Object.assign(sections, json)
                  } catch (error) {
                    log(entry.id, "warn", "Its part of a personal export failed", messageOf(error))
                  }
                }
              }
              return sections
            }),
        },
      )
      yield* Effect.addFinalizer(() => unregisterExports)
      return Context.make(ComponentRuntime, runtime).pipe(
        Context.add(ComponentGateway, gateway),
        Context.add(ComponentHooks, hooksShape),
      )
    }),
  )

/**
 * The public addresses of a host name. A name that does not resolve, or a lookup that fails,
 * rejects with `unresolved` (worth retrying); `localhost` or any private, loopback or link-local
 * address rejects with `not_public`.
 */
export const resolvePublicWith =
  (lookup: Resolve) =>
  async (hostname: string): Promise<ReadonlyArray<string>> => {
    const host = normalizeHost(hostname)
    if (host.length === 0 || isLocalName(host)) {
      throw new NetError(`${hostname} is not a public host`, "not_public")
    }
    let addresses: ReadonlyArray<string>
    try {
      addresses = isIP(host) === 0 ? await lookup(host) : [host]
    } catch (error) {
      throw new NetError(`${hostname} could not be looked up: ${messageOf(error)}`, "unresolved")
    }
    if (addresses.length === 0) throw new NetError(`${hostname} does not resolve`, "unresolved")
    if (!addresses.every(isPublicAddress)) {
      throw new NetError(`${hostname} resolves to a private address`, "not_public")
    }
    return addresses
  }

const resolvePublic = resolvePublicWith(resolveHost)

/**
 * `host.net.fetch`: https to public addresses, connected to the address checked so a second DNS
 * answer cannot rebind it, and redirects handed back rather than followed (the next hop is a new
 * call, checked again). A host and port the operator listed for this component
 * (`COMPONENT_PRIVATE_HOSTS`) may be private and plain http, as a model server on the local network
 * rarely has TLS; a link-local address (cloud metadata) never, listed or not. Only the standard
 * request fields go on: Bun's own (`unix`, `proxy`, `tls`…) would bypass the address check, and no
 * proxy from the environment is used.
 */
export const policedFetchWith =
  (lookup: Resolve, privateHosts: ReadonlyArray<ComponentPrivateHost>, base: FetchFn = fetch) =>
  (componentId: string) =>
  async (raw: string, init?: ComponentFetchInit): Promise<Response> => {
    const timeoutMs = fetchLimit(
      init?.timeoutMs,
      FETCH_TIMEOUT_MS,
      FETCH_MAX_TIMEOUT_MS,
      "timeoutMs",
    )
    const maxBytes = fetchLimit(init?.maxBytes, FETCH_MAX_BYTES, FETCH_MAX_MAX_BYTES, "maxBytes")
    const deadline = AbortSignal.timeout(timeoutMs)
    const late = () => new NetError(`${raw} took longer than ${timeoutMs} ms`, "timeout")
    const expired = Promise.withResolvers<never>()
    expired.promise.catch(() => undefined)
    deadline.addEventListener("abort", () => expired.reject(late()), { once: true })
    /** `work`, or `timeout` once the deadline passes: a lookup that never answers is cut too. */
    const inTime = <A>(work: Promise<A>): Promise<A> => Promise.race([work, expired.promise])
    if (!URL.canParse(raw)) throw new NetError(`${raw} is not a URL`, "refused")
    const url = new URL(raw)
    if (url.username !== "" || url.password !== "") {
      throw new NetError("A URL must not carry credentials", "refused")
    }
    const host = normalizeHost(url.hostname)
    const port = Number(url.port || (url.protocol === "http:" ? 80 : 443))
    const listed = privateHosts.some(
      (entry) => entry.componentId === componentId && entry.host === host && entry.port === port,
    )
    if (url.protocol !== "https:" && !(listed && url.protocol === "http:")) {
      throw new NetError(`${raw} is not https`, "refused")
    }
    let addresses: ReadonlyArray<string>
    if (listed) {
      try {
        addresses = isIP(host) === 0 ? await inTime(lookup(host)) : [host]
      } catch (error) {
        if (error instanceof NetError) throw error
        throw new NetError(`${host} could not be looked up: ${messageOf(error)}`, "unresolved")
      }
      if (addresses.length === 0) throw new NetError(`${host} does not resolve`, "unresolved")
      if (addresses.some(isLinkLocalAddress)) {
        throw new NetError(`${host} resolves to a link-local address`, "not_public")
      }
    } else {
      addresses = await inTime(resolvePublicWith(lookup)(host))
    }
    const signal = init?.signal === undefined ? deadline : AbortSignal.any([init.signal, deadline])
    const response = await pinnedFetch(addresses[0]!, base)(url, {
      ...(init?.method === undefined ? {} : { method: init.method }),
      ...(init?.headers === undefined ? {} : { headers: init.headers }),
      ...(init?.body === undefined ? {} : { body: init.body }),
      signal,
      redirect: "manual",
      proxy: false,
    }).catch((error: unknown) => {
      throw deadline.aborted ? late() : error
    })
    return limitedResponse(response, maxBytes, deadline, late)
  }

/** `host.net.fetch`'s default and largest time limit, from the lookup to the body's last byte. */
const FETCH_TIMEOUT_MS = 30_000
const FETCH_MAX_TIMEOUT_MS = 5 * 60_000
/** Its default and largest answer, counted as the component reads it: after decompression. */
const FETCH_MAX_BYTES = 10 * 1024 * 1024
const FETCH_MAX_MAX_BYTES = 100 * 1024 * 1024

/** A limit the component asked for, or the default; refused when not a positive integer under `max`. */
const fetchLimit = (asked: number | undefined, fallback: number, max: number, name: string) => {
  if (asked === undefined) return fallback
  if (!Number.isInteger(asked) || asked <= 0 || asked > max) {
    throw new NetError(`${name} must be a whole number from 1 to ${max}`, "refused")
  }
  return asked
}

/**
 * `response` with a body that fails with `too_large` past `maxBytes` (counted on what the
 * component reads, decompressed) and with `timeout` once `deadline` passes. The encoding and
 * length headers go, since they describe the compressed body.
 */
const limitedResponse = (
  response: Response,
  maxBytes: number,
  deadline: AbortSignal,
  late: () => NetError,
): Response => {
  const source = response.body
  if (source === null) return response
  const reader = source.getReader()
  let size = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: Awaited<ReturnType<typeof reader.read>>
      try {
        chunk = await reader.read()
      } catch (error) {
        controller.error(deadline.aborted ? late() : error)
        return
      }
      if (chunk.done) {
        controller.close()
        return
      }
      size += chunk.value.byteLength
      if (size > maxBytes) {
        void reader.cancel().catch(() => undefined)
        controller.error(new NetError(`The answer is larger than ${maxBytes} bytes`, "too_large"))
        return
      }
      controller.enqueue(chunk.value)
    },
    cancel: (reason) => reader.cancel(reason),
  })
  const headers = new Headers(response.headers)
  headers.delete("content-encoding")
  headers.delete("content-length")
  return new Response(body, { status: response.status, statusText: response.statusText, headers })
}
