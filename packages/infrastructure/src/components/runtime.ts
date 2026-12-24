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
import type { UserId } from "@audit/domain/ids"
import { Cause, Context, Effect, Exit, Layer, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises"
import { dirname, join, resolve, sep } from "node:path"
import {
  hostAddresses,
  isLocalName,
  isPublicAddress,
  normalizeHost,
  resolveHost,
} from "../address.ts"

/** How long each kind of call into a component may take. */
export interface ComponentLimits {
  readonly activateMs: number
  readonly stopMs: number
  readonly routeMs: number
  readonly eventMs: number
  readonly jobMs: number
  readonly searchMs: number
}

export const defaultComponentLimits: ComponentLimits = {
  activateMs: 30_000,
  stopMs: 10_000,
  routeMs: 30_000,
  eventMs: 30_000,
  // Under pg-boss's 15-minute expiry, so a hung job fails here first.
  jobMs: 10 * 60_000,
  searchMs: 2_000,
}

/** A job of a component that is not running waits this long before it is looked at again. */
const PARK_MS = 60 * 60_000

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

/** Job names go into schedule keys, which pg-boss limits to these characters. */
const jobName = (name: string): string => {
  if (!/^[A-Za-z0-9_.-]{1,100}$/.test(name)) {
    throw new Error(`Job names are 1 to 100 letters, digits, "_", "." or "-": ${name}`)
  }
  return name
}

interface Route {
  readonly method: ComponentMethod
  readonly segments: ReadonlyArray<string>
  readonly handler: (request: never) => Promise<Response>
}

const compile = (method: string, path: string, handler: Route["handler"]): Route => {
  if (!METHODS.includes(method as ComponentMethod)) throw new Error(`Unknown method ${method}`)
  if (!/^\/[A-Za-z0-9:._~/-]*$/.test(path)) throw new Error(`Route paths start with /: ${path}`)
  return {
    method: method as ComponentMethod,
    segments: path.split("/").filter((segment) => segment.length > 0),
    handler,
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

interface Running {
  readonly id: ComponentId
  readonly version: string
  readonly manifest: ComponentManifest
  readonly dir: string
  readonly routes: Array<Route>
  readonly hooks: Array<Route>
  readonly jobs: Map<string, (data: unknown) => Promise<void>>
  readonly events: Map<string, Array<(event: ComponentEvent) => Promise<void>>>
  search:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<ComponentSearchHit>>)
    | undefined
  stop: (() => Promise<void>) | undefined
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
  readonly asset: (id: string, version: string, file: string) => ComponentAsset | undefined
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
      const cacheRoot = join(config.dataDir, "components")

      /** Runs a use case for a component; a failure rejects with its message. */
      const run = async <A, E>(
        effect: Effect.Effect<A, E, ApplicationServices | SqlClient.SqlClient>,
      ): Promise<A> => {
        const exit = await Effect.runPromiseExitWith(context)(effect)
        if (Exit.isSuccess(exit)) return exit.value
        const error = Cause.squash(exit.cause)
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

      /** The unpacked package, checked against its stored hash the first time it is unpacked. */
      const unpack = async (component: ComponentToRun): Promise<string> => {
        const dir = join(cacheRoot, component.sha256)
        if (
          await stat(join(dir, ".complete")).then(
            () => true,
            () => false,
          )
        )
          return dir
        const bytes = await run(store.readPackage(component.id))
        if (bytes === undefined) throw new Error("Its package is not stored")
        if (sha256Hex(bytes) !== component.sha256) {
          throw new Error("Its stored package does not match its SHA-256; reinstall it")
        }
        const zip = new Blob([bytes])
        const staging = `${dir}.${randomUUID()}.tmp`
        try {
          const entries = await run(archive.list(zip, { maxEntries: COMPONENT_MAX_ENTRIES }))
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
            await Bun.write(target, await run(archive.read(zip, entry)))
          }
          await Bun.write(join(staging, ".complete"), component.sha256)
          await rm(dir, { recursive: true, force: true })
          await rename(staging, dir)
        } finally {
          await rm(staging, { recursive: true, force: true })
        }
        return dir
      }

      const query = <Row extends object>(text: string, params?: ReadonlyArray<unknown>) =>
        sql
          .unsafe<Row>(text, (params ?? []) as Array<never>)
          .pipe(Effect.map((rows) => rows as ReadonlyArray<Row>))

      const host = (entry: Running, open: () => boolean): ServerHost => {
        const id = entry.id
        const searchPath = `"${componentSchemaName(id)}", public`
        const scoped = <A, E, R>(work: Effect.Effect<A, E, R>) =>
          sql.withTransaction(
            Effect.gen(function* () {
              // Local to the transaction: the path never outlives it on a pooled connection.
              yield* sql`select set_config('search_path', ${searchPath}, true)`
              return yield* work
            }),
          )
        const register = (what: string, add: () => void) => {
          if (!open()) throw new Error(`${what} after the component stopped`)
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
                      catch: (error) => error,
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
          },
          http: {
            route: (method, path, handler) =>
              register("route", () => entry.routes.push(compile(method, path, handler))),
            hook: (method, path, handler) =>
              register("hook", () => entry.hooks.push(compile(method, path, handler))),
          },
          jobs: {
            handle: (name, handler) =>
              register("job handler", () => entry.jobs.set(jobName(name), handler)),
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
                  },
                  { key: componentScheduleKey(id, name) },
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
                }),
              ),
          },
          realtime: {
            publish: (userId, topic, data) =>
              run(publishComponentRealtime(id, userId, topic, data)),
          },
          search: {
            provide: (provider) => register("search provider", () => (entry.search = provider)),
          },
          trail: { record: (trailEntry) => run(recordComponentTrail(id, trailEntry)) },
          net: { resolvePublic },
        }
      }

      const deactivate = async (id: string) => {
        const entry = running.get(id)
        if (entry === undefined) return
        running.delete(id)
        headers = headersOf(running.values())
        const stop = entry.stop
        entry.routes.length = 0
        entry.hooks.length = 0
        entry.jobs.clear()
        entry.events.clear()
        entry.search = undefined
        entry.stop = undefined
        if (stop === undefined) return
        await withTimeout(stop, limits.stopMs, "Stopping").catch((error: unknown) =>
          log(id, "error", "Component failed to stop cleanly", messageOf(error)),
        )
      }

      const activate = async (component: ComponentToRun) => {
        await deactivate(component.id)
        const dir = await unpack(component)
        const entry: Running = {
          id: component.id,
          version: component.version,
          manifest: component.manifest,
          dir,
          routes: [],
          hooks: [],
          jobs: new Map(),
          events: new Map(),
          search: undefined,
          stop: undefined,
        }
        if (component.manifest.server !== undefined) {
          let open = true
          try {
            // Runtime-selected by design: the installed package's own server bundle.
            const path = join(dir, component.manifest.server)
            const module = (await withTimeout(
              () => import(path),
              limits.activateMs,
              "Loading the server module",
            )) as {
              readonly default?: Partial<ComponentServer>
            }
            const server = module.default
            if (typeof server?.activate !== "function") {
              throw new Error("The server module must default-export defineServer({ activate })")
            }
            const activateServer = server.activate
            const stop = await withTimeout(
              () => activateServer(host(entry, () => open)),
              limits.activateMs,
              "activate",
            )
            entry.stop = typeof stop === "function" ? stop : undefined
          } catch (error) {
            open = false
            throw error
          }
        }
        running.set(component.id, entry)
        headers = headersOf(running.values())
        // Jobs put back while it was not running are due again.
        await run(
          sql`
            update pgboss.job set start_after = now()
            where name = ${componentJob.name} and state = 'created'
              and data->>'component' = ${component.id} and start_after > now()`,
        )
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
        const input: ComponentRequest = {
          request,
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
          if (!(response instanceof Response))
            throw new Error("The handler did not return a Response")
          return response
        } catch (error) {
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
          const member = await run(findMember(userId))
          if (member === null) return new Response(null, { status: 403 })
          return dispatch(entry, entry.routes, path, request, member)
        },
        hook: async (id, path, request) => {
          const entry = running.get(id)
          return entry === undefined
            ? undefined
            : dispatch(entry, entry.hooks, path, request, undefined)
        },
        asset: (id, version, file) => {
          const entry = running.get(id)
          if (entry === undefined || entry.version !== version) return undefined
          if (file !== entry.manifest.web && file !== entry.manifest.style) return undefined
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

      // Jobs: one queue for every component. A job of a component not running here waits.
      yield* jobs.work(componentJob, (payload) =>
        Effect.gen(function* () {
          const entry = running.get(payload.component)
          if (entry === undefined) {
            const row = yield* store.find(payload.component as ComponentId)
            if (row === undefined || row.status === "uninstalled") return
            yield* jobs.enqueue(componentJob, payload, {
              startAfter: new Date(Date.now() + PARK_MS),
            })
            return
          }
          const handler = entry.jobs.get(payload.job)
          if (handler === undefined) {
            return yield* Effect.fail(
              new Error(`${payload.component} has no handler for job ${payload.job}`),
            )
          }
          yield* Effect.tryPromise({
            try: () => withTimeout(() => handler(payload.data), limits.jobMs, `job ${payload.job}`),
            catch: (error) => {
              log(entry.id, "error", `Component job ${payload.job} failed`, messageOf(error))
              return error
            },
          })
        }),
      )

      yield* Effect.addFinalizer(() =>
        Effect.promise(() => Promise.all([...running.keys()].map(deactivate))),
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
            [...running.values()].map(({ id, version, manifest }): ActiveComponent => ({
              id,
              version,
              manifest,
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
const resolvePublic = async (hostname: string): Promise<ReadonlyArray<string>> => {
  const host = normalizeHost(hostname)
  if (host.length === 0 || isLocalName(host)) throw new Error(`${hostname} is not a public host`)
  const addresses = await hostAddresses(host, resolveHost)
  if (addresses.length === 0) throw new Error(`${hostname} does not resolve`)
  if (!addresses.every(isPublicAddress))
    throw new Error(`${hostname} resolves to a private address`)
  return addresses
}
