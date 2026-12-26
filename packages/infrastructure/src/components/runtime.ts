/**
 * Runs components in this process. A component is trusted like the server itself (no sandbox):
 * its package is unpacked to a cache folder under DATA_DIR named by its SHA-256 (checked against
 * the hash stored with it), its server module imported from there, and `activate` called with a
 * host built on the application's use cases. Everything it registers (routes, hooks, jobs, event
 * handlers, a search provider) is kept per component and dropped when it stops.
 *
 * Every call into a component is time-limited and caught: a component that throws or hangs
 * answers 500 (or 504), is logged with its id, and never takes the server or another component
 * down.
 */
import {
  componentJob,
  componentScheduleKey,
  findMember,
  memberCan,
  searchMembers,
  publishComponentRealtime,
  readSecret,
  recordComponentTrail,
  removeSecret,
  sendComponentNotification,
  writeSecret,
} from "@audit/application/components/host"
import {
  type ActiveComponent,
  ComponentActivationFailed,
  ComponentRuntime,
  ComponentStore,
  type ComponentToRun,
} from "@audit/application/components/ports"
import { sha256Hex } from "@audit/application/components/package"
import type { ApplicationServices } from "@audit/application/services"
import { AppConfig } from "@audit/application/shared/config"
import { EventBus } from "@audit/application/shared/event-bus"
import { Jobs } from "@audit/application/shared/jobs"
import { ZipArchive } from "@audit/application/shared/zip"
import type {
  ComponentEvent,
  ComponentMethod,
  ComponentRequest,
  ComponentSearchHit,
  ComponentServer,
  ComponentUserRequest,
  ServerHost,
} from "@audit/component-sdk/server"
import {
  type ComponentId,
  type ComponentManifest,
  componentSchemaName,
  isPackagePath,
} from "@audit/domain/components/manifest"
import { COMPONENT_MAX_ENTRIES, type ComponentSearchGroup } from "@audit/domain/components/schema"
import { jobNameProblem } from "@audit/domain/components/host-rules"
import { parseRange, parseVersion, satisfies } from "@audit/domain/components/semver"
import type { UserId } from "@audit/domain/ids"
import { Cause, Context, Data, Effect, Exit, Layer, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readdir, rename, rm } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import { isIP } from "node:net"
import {
  isLocalName,
  isPublicAddress,
  normalizeHost,
  type Resolve,
  resolveHost,
} from "../address.ts"

/** How long each kind of call into a component may take. */
export interface ComponentLimits {
  readonly activateMs: number
  readonly stopMs: number
  readonly routeMs: number
  readonly eventMs: number
  /** A job's time limit unless its handler sets its own. */
  readonly jobMs: number
  /** The most a handler may set: under pg-boss's 15-minute expiry, so a hung job fails here. */
  readonly jobMaxMs: number
  readonly searchMs: number
  /** One `host.db` statement, and a transaction left idle. */
  readonly statementMs: number
  /**
   * How long a job run that passed its limit keeps its component's job slot while it winds down.
   * With `jobMaxMs` it stays under pg-boss's 15-minute expiry.
   */
  readonly jobOverrunMs: number
}

export const defaultComponentLimits: ComponentLimits = {
  activateMs: 30_000,
  stopMs: 10_000,
  routeMs: 30_000,
  eventMs: 30_000,
  jobMs: 2 * 60_000,
  jobMaxMs: 10 * 60_000,
  searchMs: 2_000,
  statementMs: 30_000,
  jobOverrunMs: 4 * 60_000,
}

/** Request bodies a route takes unless it sets its own limit; hooks take far less. */
const ROUTE_BODY_BYTES = 10 * 1024 * 1024
const HOOK_BODY_BYTES = 1024 * 1024
const MAX_BODY_BYTES = 100 * 1024 * 1024

/** Jobs handled at once on this instance across components; each component runs one at a time. */
const JOB_CONCURRENCY = 4

/** A job of a component that is not running waits this long before it is looked at again. */
const PARK_MS = 60 * 60_000

/** The id of the parked copy of job `id`: the same for every attempt of that job. */
const parkedId = (id: string) => {
  const hex = sha256Hex(`parked:${id}`)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const METHODS: ReadonlyArray<ComponentMethod> = ["GET", "POST", "PUT", "PATCH", "DELETE"]

const CONTENT_TYPES: Record<string, string> = {
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
}

class TimedOut extends Error {}

const withTimeout = <A>(work: () => Promise<A>, ms: number, what: string): Promise<A> => {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new TimedOut(`${what} took longer than ${ms} ms`)), ms)
  return Promise.race([Promise.resolve().then(work), late.promise]).finally(() =>
    clearTimeout(timer),
  )
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const jobName = (name: string): string => {
  const problem = jobNameProblem(name)
  if (problem !== null) throw new Error(problem)
  return name
}

interface Route {
  readonly method: ComponentMethod
  readonly segments: ReadonlyArray<string>
  readonly handler: (request: never) => Promise<Response>
  readonly maxBodyBytes: number
}

const compile = (
  method: string,
  path: string,
  handler: Route["handler"],
  maxBodyBytes: number | undefined,
  fallback: number,
): Route => {
  if (!METHODS.includes(method as ComponentMethod)) throw new Error(`Unknown method ${method}`)
  if (!/^\/[A-Za-z0-9:._~/-]*$/.test(path)) throw new Error(`Route paths start with /: ${path}`)
  if (
    maxBodyBytes !== undefined &&
    (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 0 || maxBodyBytes > MAX_BODY_BYTES)
  ) {
    throw new Error(`maxBodyBytes is a whole number of bytes up to ${MAX_BODY_BYTES}`)
  }
  return {
    method: method as ComponentMethod,
    segments: path.split("/").filter((segment) => segment.length > 0),
    handler,
    maxBodyBytes: maxBodyBytes ?? fallback,
  }
}

class BodyTooLarge extends Error {}

interface LimitedRequest {
  readonly request: Request
  /** Whether the body went past the limit, whatever the handler made of its failed read. */
  readonly overflowed: () => boolean
}

/**
 * The request with its body cut off at `limit` bytes: a declared length over it is refused at
 * once, and a body that streams past it fails the handler's read and answers 413.
 */
const limitBody = (request: Request, limit: number): LimitedRequest | "too-large" => {
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (declared > limit) return "too-large"
  let seen = 0
  const overflowed = () => seen > limit
  if (request.body === null) return { request, overflowed }
  const counted = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        seen += chunk.byteLength
        if (seen > limit) controller.error(new BodyTooLarge(`The body is over ${limit} bytes`))
        else controller.enqueue(chunk)
      },
    }),
  )
  return {
    request: new Request(request, { body: counted, duplex: "half" } as RequestInit),
    overflowed,
  }
}

/** What `host.net.resolvePublic` rejects with; `code` says whether a retry may help. */
class NetError extends Error {
  constructor(
    message: string,
    readonly code: "unresolved" | "not_public",
  ) {
    super(message)
  }
}

const match = (routes: ReadonlyArray<Route>, method: string, path: string) => {
  const parts = path.split("/").filter((segment) => segment.length > 0)
  for (const route of routes) {
    if (route.method !== method || route.segments.length !== parts.length) continue
    const params: Record<string, string> = {}
    const fits = route.segments.every((segment, index) => {
      const part = parts[index]!
      if (segment.startsWith(":")) {
        params[segment.slice(1)] = decodeURIComponent(part)
        return true
      }
      return segment === part
    })
    if (fits) return { route, params }
  }
  return undefined
}

interface JobHandler {
  readonly run: (data: unknown, context: { readonly signal: AbortSignal }) => Promise<void>
  /** Its time limit. */
  readonly ms: number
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

interface Running {
  readonly id: ComponentId
  readonly version: string
  readonly manifest: ComponentManifest
  readonly sha256: string
  readonly dir: string
  readonly routes: Array<Route>
  readonly hooks: Array<Route>
  readonly jobs: Map<string, JobHandler>
  /** The signals of its runs in progress, aborted when it stops. */
  readonly runs: Set<AbortController>
  /** Unmarks its code as loaded (see `hold`); does nothing when it has no server module. */
  release: () => void
  readonly events: Map<string, Array<(event: ComponentEvent) => Promise<void>>>
  search:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<ComponentSearchHit>>)
    | undefined
  stop: (() => Promise<void>) | undefined
  /** Set when it stops or fails to start: every host call from then on is refused. */
  closed: boolean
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

/**
 * The HTTP side of the running components, for the server's routes: a plain promise API the
 * composition hands to the HTTP app.
 */
export interface ComponentGatewayShape {
  /** `/api/components/<id><path>`; `undefined` when the component or route does not exist. */
  readonly route: (
    id: string,
    path: string,
    request: Request,
    userId: string,
  ) => Promise<Response | undefined>
  /** `/hooks/<id><path>`; `undefined` when the component or hook does not exist. */
  readonly hook: (id: string, path: string, request: Request) => Promise<Response | undefined>
  /** A web or style file the running component's manifest names, at its running version. */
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
}

/** An error thrown by a component's own code; `cause` is what it threw. */
class ComponentCodeFailed extends Data.TaggedError("ComponentCodeFailed")<{
  readonly message: string
  readonly cause?: unknown
}> {}

const codeFailed = (cause: unknown) => new ComponentCodeFailed({ message: messageOf(cause), cause })

/** `ComponentRuntime` and `ComponentGateway` over one set of running components. */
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

      // A component's own timers and sockets run outside every call the host makes, so an error
      // there would end the process (and, with a restart policy, loop on the same component).
      // While some component's code is loaded, such errors are logged instead. With none, the
      // default stays: an unhandled error is the app's own, and ending the process is safe.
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
       * The unpacked package. Each process unpacks it again from the stored bytes, checked against
       * the stored hash, the first time it runs it: files left in DATA_DIR are never imported
       * unchecked. Rehashing them would read as much as unpacking does.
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
          }
          await rm(dir, { recursive: true, force: true })
          await rename(staging, dir)
        } finally {
          await rm(staging, { recursive: true, force: true })
        }
        unpacked.add(component.sha256)
        return dir
      }

      const query = <Row extends object>(text: string, params?: ReadonlyArray<unknown>) =>
        sql
          .unsafe<Row>(text, (params ?? []) as Array<never>)
          .pipe(Effect.map((rows) => rows as ReadonlyArray<Row>))

      const host = (entry: Running): ServerHost => {
        const id = entry.id
        const searchPath = `"${componentSchemaName(id)}", public`
        const timeout = `${limits.statementMs}ms`
        const scoped = <A, E, R>(work: Effect.Effect<A, E, R>) =>
          sql.withTransaction(
            Effect.gen(function* () {
              // Local to the transaction: none of it outlives it on a pooled connection. The
              // timeouts keep a hung statement or an abandoned transaction from holding one.
              yield* sql`
                select set_config('search_path', ${searchPath}, true),
                  set_config('statement_timeout', ${timeout}, true),
                  set_config('idle_in_transaction_session_timeout', ${timeout}, true)`
              return yield* work
            }),
          )
        const stopped = () => new Error(`${id} has stopped; its host no longer answers`)
        /** A use case for the component, refused once it stopped (or never started). */
        const run = <A, E>(
          effect: Effect.Effect<A, E, ApplicationServices | SqlClient.SqlClient>,
        ): Promise<A> => (entry.closed ? Promise.reject(stopped()) : runEffect(effect))
        const register = (what: string, add: () => void) => {
          if (entry.closed) throw new Error(`${what} after the component stopped`)
          add()
        }
        return {
          id,
          version: entry.version,
          url: config.url.origin,
          log: {
            info: (message, details) => log(id, "info", message, details),
            warn: (message, details) => log(id, "warn", message, details),
            error: (message, error) => log(id, "error", message, error),
          },
          db: {
            query: (text, params) => run(scoped(query(text, params))),
            transaction: (body) =>
              run(
                scoped(
                  Effect.gen(function* () {
                    const inner = yield* Effect.context<SqlClient.SqlClient>()
                    return yield* Effect.tryPromise({
                      try: () =>
                        body({
                          query: <Row extends object>(
                            text: string,
                            params?: ReadonlyArray<unknown>,
                          ) =>
                            Effect.runPromiseWith(inner)(query<Row>(text, params)).catch(
                              (error: unknown) => {
                                throw error instanceof Error ? error : new Error(messageOf(error))
                              },
                            ),
                        }),
                      catch: codeFailed,
                    })
                  }),
                ),
              ),
          },
          secrets: {
            get: (name) => run(readSecret(id, name)),
            set: (name, value) => run(writeSecret(id, name, value)),
            delete: (name) => run(removeSecret(id, name)),
          },
          users: {
            get: (userId) => run(findMember(userId)),
            can: (userId, action, entityId) => run(memberCan(userId, action, entityId)),
            search: (viewerId, text, limit) => run(searchMembers(viewerId, text, limit)),
          },
          http: {
            route: (method, path, handler, routeOptions) =>
              register("route", () =>
                entry.routes.push(
                  compile(method, path, handler, routeOptions?.maxBodyBytes, ROUTE_BODY_BYTES),
                ),
              ),
            hook: (method, path, handler, hookOptions) =>
              register("hook", () =>
                entry.hooks.push(
                  compile(method, path, handler, hookOptions?.maxBodyBytes, HOOK_BODY_BYTES),
                ),
              ),
          },
          jobs: {
            handle: (name, handler, handlerOptions) =>
              register("job handler", () => {
                const ms = handlerOptions?.timeLimitMs ?? limits.jobMs
                if (!Number.isInteger(ms) || ms <= 0 || ms > limits.jobMaxMs) {
                  throw new Error(`timeLimitMs is a whole number of ms up to ${limits.jobMaxMs}`)
                }
                entry.jobs.set(jobName(name), { run: handler, ms })
              }),
            enqueue: (name, data, jobOptions) =>
              run(
                jobs.enqueue(
                  componentJob,
                  {
                    component: id,
                    job: jobName(name),
                    data: JSON.parse(JSON.stringify(data ?? null)),
                  },
                  {
                    // The worker runs one job of a group at a time.
                    group: id,
                    ...(jobOptions?.startAfter === undefined
                      ? {}
                      : { startAfter: jobOptions.startAfter }),
                    ...(jobOptions?.singletonKey === undefined
                      ? {}
                      : { singletonKey: `${id}:${name}:${jobOptions.singletonKey}` }),
                  },
                ),
              ),
            schedule: (name, cron, data) =>
              run(
                jobs.schedule(
                  componentJob,
                  cron,
                  {
                    component: id,
                    job: jobName(name),
                    data: JSON.parse(JSON.stringify(data ?? null)),
                    // A run that finds the component stopped is dropped, not kept.
                    scheduled: true,
                  },
                  { key: componentScheduleKey(id, name), group: id },
                ),
              ),
          },
          events: {
            on: (type, handler) =>
              register("event handler", () => {
                const handlers = entry.events.get(type) ?? []
                handlers.push(handler)
                entry.events.set(type, handlers)
              }),
          },
          notifications: {
            send: (notification) =>
              run(
                sendComponentNotification(id, {
                  userId: notification.userId,
                  title: notification.title,
                  body: notification.body ?? null,
                  path: notification.path,
                  groupKey: notification.groupKey ?? randomUUID(),
                  kind: null,
                  entityId: null,
                }).pipe(Effect.asVoid),
              ),
          },
          realtime: {
            publish: (userId, topic, data) =>
              run(publishComponentRealtime(id, { to: "user", userId }, topic, data)),
          },
          search: {
            provide: (provider) => register("search provider", () => (entry.search = provider)),
          },
          trail: { record: (trailEntry) => run(recordComponentTrail(id, trailEntry)) },
          net: { resolvePublic },
        }
      }

      /** Calls a stop function, bounded and logged; it never throws. */
      const callStop = (id: string, stop: () => Promise<void>) =>
        withTimeout(stop, limits.stopMs, "Stopping").catch((error: unknown) =>
          log(id, "error", "Component failed to stop cleanly", messageOf(error)),
        )

      const deactivate = async (id: string) => {
        const entry = running.get(id)
        if (entry === undefined) return
        running.delete(id)
        headers = headersOf(running.values())
        const stop = entry.stop
        entry.closed = true
        for (const controller of entry.runs) controller.abort(new Error(`${id} stopped`))
        entry.routes.length = 0
        entry.hooks.length = 0
        entry.jobs.clear()
        entry.events.clear()
        entry.search = undefined
        entry.stop = undefined
        if (stop !== undefined) await callStop(id, stop)
        entry.release()
      }

      /**
       * Imports the server module and runs `activate`. When either takes too long the component is
       * reported failed and its host closed, and a stop function `activate` returns later is still
       * called, so work it started does not outlive the failure.
       */
      const startServer = async (entry: Running, path: string) => {
        const module = (await withTimeout(
          // Runtime-selected by design: the installed package's own server bundle.
          () => import(path),
          limits.activateMs,
          "Loading the server module",
        )) as { readonly default?: Partial<ComponentServer> }
        const server = module.default
        if (typeof server?.activate !== "function") {
          throw new Error("The server module must default-export defineServer({ activate })")
        }
        const activateServer = server.activate
        const pending = Promise.resolve().then(() => activateServer(host(entry)))
        try {
          const stop = await withTimeout(() => pending, limits.activateMs, "activate")
          return typeof stop === "function" ? stop : undefined
        } catch (error) {
          entry.closed = true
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

      const activate = async (component: ComponentToRun) => {
        // The stored package may predate an upgrade of the server it no longer fits.
        const version = parseVersion(options.version)
        const range = parseRange(component.manifest.engines.audit)
        if (version === null || range === null || !satisfies(version, range)) {
          throw new Error(
            `It needs audit ${component.manifest.engines.audit}; this server is ${options.version}`,
          )
        }
        await deactivate(component.id)
        const dir = await unpack(component)
        const entry: Running = {
          id: component.id,
          version: component.version,
          manifest: component.manifest,
          sha256: component.sha256,
          dir,
          routes: [],
          hooks: [],
          jobs: new Map(),
          events: new Map(),
          search: undefined,
          stop: undefined,
          closed: false,
          runs: new Set(),
          release: () => undefined,
        }
        if (component.manifest.server !== undefined) {
          entry.release = hold()
          try {
            entry.stop = await startServer(entry, join(dir, component.manifest.server))
          } catch (error) {
            entry.release()
            throw error
          }
        }
        try {
          // Jobs put back while it was not running are due again; delayed ones keep their time.
          await runEffect(
            sql`
              update pgboss.job set start_after = now()
              where name = ${componentJob.name} and state = 'created'
                and data->>'component' = ${component.id} and data->>'parked' = 'true'
                and start_after > now()`,
          )
        } catch (error) {
          entry.closed = true
          if (entry.stop !== undefined) await callStop(entry.id, entry.stop)
          entry.release()
          throw error
        }
        if (disposed) {
          // The server stopped while this one was starting.
          entry.closed = true
          if (entry.stop !== undefined) await callStop(entry.id, entry.stop)
          entry.release()
          return
        }
        running.set(component.id, entry)
        headers = headersOf(running.values())
      }

      /**
       * Runs one job. At its time limit, or when the component stops, its signal is aborted; the
       * run still holds the component's job slot (the worker waits for it) until it settles, so a
       * retry cannot run beside it. One that has not settled `jobOverrunMs` later is left behind:
       * logged, and noted on the component for the owner.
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

      const dispatch = async (
        entry: Running,
        routes: ReadonlyArray<Route>,
        path: string,
        request: Request,
        user: ComponentUserRequest["user"] | undefined,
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
              )(user === undefined ? input : { ...input, user }),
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
        route: async (id, path, request, userId) => {
          const entry = running.get(id)
          if (entry === undefined) return undefined
          const member = await runEffect(findMember(userId))
          if (member === null) return new Response(null, { status: 403 })
          return dispatch(entry, entry.routes, path, request, member)
        },
        hook: async (id, path, request) => {
          const entry = running.get(id)
          return entry === undefined
            ? undefined
            : dispatch(entry, entry.hooks, path, request, undefined)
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

      // Unpacked packages no wanted-running component uses (old versions, uninstalled ones,
      // staging folders a crash left) are removed at start; nothing imports them any more.
      const wanted = new Set(
        (yield* store.list())
          .filter((row) => row.status === "enabled" || row.status === "failed")
          .map((row) => row.sha256),
      )
      yield* Effect.promise(async () => {
        const entries = await readdir(cacheRoot).catch((): Array<string> => [])
        await Promise.all(
          entries
            .filter((entry) => !wanted.has(entry))
            .map((entry) => rm(join(cacheRoot, entry), { recursive: true, force: true })),
        )
      })

      // Events: each running component's handlers for the event's type, after it committed.
      const events = yield* bus.subscribe
      yield* events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            const { _tag, entityId, projectId, actorId, ...data } = event
            const delivered: ComponentEvent = { type: _tag, entityId, projectId, actorId, data }
            for (const entry of running.values()) {
              for (const handler of entry.events.get(_tag) ?? []) {
                void withTimeout(() => handler(delivered), limits.eventMs, `${_tag} handler`).catch(
                  (error: unknown) =>
                    log(entry.id, "error", `Component ${_tag} handler failed`, messageOf(error)),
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

      yield* Effect.addFinalizer(() =>
        Effect.promise(() => {
          disposed = true
          return Promise.all([...running.keys()].map(deactivate))
        }),
      )

      const runtime = ComponentRuntime.of({
        version: options.version,
        activate: (component) =>
          Effect.tryPromise({
            try: () => activate(component),
            catch: (error) => new ComponentActivationFailed({ message: messageOf(error) }),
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
                const provider = entry.search
                const title = entry.manifest.contributes?.search?.title
                if (provider === undefined || title === undefined) return null
                try {
                  const hits = await withTimeout(
                    () =>
                      provider({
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
      })
      return Context.make(ComponentRuntime, runtime).pipe(Context.add(ComponentGateway, gateway))
    }),
  )

/** The public addresses of a host name; rejects when any is private, loopback or link-local. */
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
