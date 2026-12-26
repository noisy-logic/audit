/**
 * A `ServerHost` for tests that applies the real host's rules: the component's own schema in a
 * fresh Postgres database (migrations applied as the app would), secrets, job names, topics,
 * realtime data, trail actions and notifications checked with `@audit/component-sdk/rules` (what
 * the host itself uses), member ids that must be real ids, route bodies cut at their limit,
 * routes answering 504 after 30 seconds, search cut off after 2 seconds and at `limit`, jobs run
 * one at a time with the host's retries, and `resolvePublic` with the app's private-range rule
 * and error codes over a fake DNS table.
 */
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import {
  jobNameProblem,
  notificationProblem,
  realtimeDataProblem,
  secretNameProblem,
  secretValueProblem,
  topicProblem,
  trailActionProblem,
  emailVisible,
  userMatches,
  userSearchProblem,
} from "@audit/component-sdk/rules"
import type {
  ComponentEvent,
  ComponentJobContext,
  ComponentJobOptions,
  ComponentMethod,
  ComponentNotification,
  ComponentQueries,
  ComponentRequest,
  ComponentSearchHit,
  ComponentUser,
  ComponentUserMatch,
  ComponentUserRequest,
  ServerHost,
} from "@audit/component-sdk/server"
import { UserId } from "@audit/domain/ids"
import { isPublicAddress } from "@audit/infrastructure/address"
import { SQL } from "bun"
import { Schema } from "effect"

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit"
const migrations = join(import.meta.dir, "../../migrations")

const ROUTE_MS = 30_000
const SEARCH_MS = 2_000
const JOB_MS = 2 * 60_000
const MAX_JOB_MS = 10 * 60_000
const JOB_GRACE_MS = 4 * 60_000
const ROUTE_BODY = 10 * 1024 * 1024
const HOOK_BODY = 1024 * 1024
const RETRIES = 5

interface Route<R> {
  readonly method: ComponentMethod
  readonly pattern: RegExp
  readonly names: ReadonlyArray<string>
  readonly maxBodyBytes: number
  readonly handler: (request: R) => Promise<Response>
}

interface Job {
  readonly name: string
  readonly data: unknown
  startAfter: number
  readonly singletonKey: string | undefined
  attempts: number
}

const refuse = (problem: string | null): void => {
  if (problem !== null) throw new Error(problem)
}

const isUserId = Schema.is(UserId)

const compile = <R>(
  method: ComponentMethod,
  path: string,
  handler: (request: R) => Promise<Response>,
  maxBodyBytes: number,
): Route<R> => {
  if (!/^\/[A-Za-z0-9:._~/-]*$/.test(path)) throw new Error(`Route paths start with /: ${path}`)
  const names: Array<string> = []
  const pattern = new RegExp(
    `^${path.replace(/:(\w+)/g, (_, name: string) => {
      names.push(name)
      return "([^/]+)"
    })}$`,
  )
  return { method, pattern, names, maxBodyBytes, handler }
}

export interface LogEntry {
  readonly level: "info" | "warn" | "error"
  readonly message: string
  readonly details: unknown
}

export interface TestHost extends ServerHost {
  readonly sql: SQL
  readonly users: ServerHost["users"] & {
    readonly add: (user: ComponentUser) => void
    readonly remove: (id: string) => void
  }
  readonly secretValues: Map<string, string>
  readonly logs: Array<LogEntry>
  readonly sentNotifications: Array<ComponentNotification>
  readonly published: Array<{
    readonly userId: string
    readonly topic: string
    readonly data: unknown
  }>
  readonly trailEntries: Array<{
    readonly action: string
    readonly userId: string | null
    readonly details: unknown
  }>
  /** Answers of the fake DNS; unknown names do not resolve. */
  readonly dns: Map<string, ReadonlyArray<string>>
  readonly resolved: Array<string>
  /** Calls a member route as `user`. */
  readonly call: (
    user: ComponentUser,
    method: ComponentMethod,
    path: string,
    init?: {
      readonly body?: unknown
      readonly raw?: Uint8Array
      /** A body that arrives over time; the route reads it as it comes. */
      readonly stream?: ReadableStream<Uint8Array>
      readonly headers?: Record<string, string>
    },
  ) => Promise<Response>
  /** Calls a hook route, without a session. */
  readonly callHook: (method: ComponentMethod, path: string) => Promise<Response>
  readonly searchProvider: () => (input: {
    userId: string
    text: string
    limit: number
  }) => Promise<ReadonlyArray<ComponentSearchHit>>
  readonly jobQueue: Array<Job>
  readonly scheduled: Array<{ readonly name: string; readonly cron: string }>
  /**
   * Runs every job due now (or all with `ignoreDelay`) once, one at a time as the host does; a
   * rejected job is retried up to five times, 30 seconds later and doubling, as the host does.
   */
  readonly runJobs: (options?: {
    readonly ignoreDelay?: boolean
    readonly concurrent?: boolean
  }) => Promise<Array<unknown>>
  /** Aborts the signal of every running job, as stopping the component does. */
  readonly abortJobs: () => void
  /** Delivers an app event to the component's handlers. */
  readonly emit: (event: ComponentEvent) => Promise<void>
  readonly close: () => Promise<void>
}

class TimedOut extends Error {}

const withTimeout = <A>(work: () => Promise<A>, ms: number): Promise<A> => {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new TimedOut(`took longer than ${ms} ms`)), ms)
  return Promise.race([work(), late.promise]).finally(() => clearTimeout(timer))
}

/** A handler's answer as the host gives it: 504 after the route limit, 500 when it throws. */
const answer = async (handler: () => Promise<Response>): Promise<Response> => {
  try {
    return await withTimeout(handler, ROUTE_MS)
  } catch (error) {
    return new Response(null, { status: error instanceof TimedOut ? 504 : 500 })
  }
}

const queries = (client: SQL): ComponentQueries => ({
  query: async <Row extends object>(text: string, params: ReadonlyArray<unknown> = []) =>
    (await client.unsafe(text, [...params])) as ReadonlyArray<Row>,
})

/** The route matching `path`, with its `:name` values and query. */
const dispatch = <R>(
  table: ReadonlyArray<Route<R>>,
  method: ComponentMethod,
  path: string,
): { route: Route<R>; params: Record<string, string>; query: URLSearchParams } | null => {
  const [pathname = "", search = ""] = path.split("?")
  for (const route of table) {
    const match = route.method === method ? route.pattern.exec(pathname) : null
    if (match === null) continue
    const params = Object.fromEntries(
      route.names.map((key, index) => [key, decodeURIComponent(match[index + 1] ?? "")]),
    )
    return { route, params, query: new URLSearchParams(search) }
  }
  return null
}

export const makeTestHost = async (url = "https://app.example.test"): Promise<TestHost> => {
  const name = `mail_test_${Bun.randomUUIDv7().replaceAll("-", "")}`
  const admin = new SQL(adminUrl)
  await admin.unsafe(`create database ${name}`)
  await admin.unsafe(`alter database ${name} set search_path to mail, public`)
  const databaseUrl = new URL(adminUrl)
  databaseUrl.pathname = `/${name}`
  const sql = new SQL(databaseUrl.toString(), { max: 8 })
  await sql.unsafe(`create schema mail`)
  for (const file of (await readdir(migrations))
    .filter((entry) => entry.endsWith(".sql"))
    .toSorted()) {
    await sql.unsafe(await Bun.file(join(migrations, file)).text())
  }

  const users = new Map<string, ComponentUser>()
  const secretValues = new Map<string, string>()
  const logs: Array<LogEntry> = []
  const notifications: Array<ComponentNotification> = []
  const published: Array<{ userId: string; topic: string; data: unknown }> = []
  const trailEntries: Array<{ action: string; userId: string | null; details: unknown }> = []
  const routes: Array<Route<ComponentUserRequest>> = []
  const hooks: Array<Route<ComponentRequest>> = []
  const handlers = new Map<
    string,
    { run: (data: unknown, context: ComponentJobContext) => Promise<void>; limitMs: number }
  >()
  const eventHandlers = new Map<string, Array<(event: ComponentEvent) => Promise<void>>>()
  const jobQueue: Array<Job> = []
  const runningJobs = new Set<AbortController>()
  const scheduled: Array<{ name: string; cron: string }> = []
  const dns = new Map<string, ReadonlyArray<string>>()
  const resolved: Array<string> = []
  let provider:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<ComponentSearchHit>>)
    | null = null

  /** The request as the host hands it on: a body over the route's limit is refused. */
  const request = (
    path: string,
    method: ComponentMethod,
    limit: number,
    init: {
      readonly body?: unknown
      readonly raw?: Uint8Array
      readonly stream?: ReadableStream<Uint8Array>
      readonly headers?: Record<string, string>
    },
  ): Request | null => {
    if (init.stream !== undefined) {
      return new Request(`${url}${path}`, {
        method,
        body: init.stream,
        headers: init.headers ?? {},
        duplex: "half",
      } as RequestInit)
    }
    const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
    const size =
      body === undefined ? 0 : typeof body === "string" ? Buffer.byteLength(body) : body.byteLength
    if (size > limit) return null
    const headers =
      init.headers ?? (init.body === undefined ? {} : { "content-type": "application/json" })
    // Two literal inits, so this also type-checks under DOM types with exact optional properties
    // (the web e2e imports this file).
    return body === undefined
      ? new Request(`${url}${path}`, { method, headers })
      : new Request(`${url}${path}`, {
          method,
          headers,
          body: body as NonNullable<RequestInit["body"]>,
        })
  }

  const host: TestHost = {
    id: "mail",
    version: "2.1.0",
    url,
    sql,
    log: {
      info: (message, details) => logs.push({ level: "info", message, details }),
      warn: (message, details) => logs.push({ level: "warn", message, details }),
      error: (message, error) => logs.push({ level: "error", message, details: String(error) }),
    },
    db: {
      ...queries(sql),
      transaction: (run) => sql.begin((tx) => run(queries(tx as unknown as SQL))) as never,
    },
    secrets: {
      get: async (key) => {
        refuse(secretNameProblem(key))
        return secretValues.get(key) ?? null
      },
      set: async (key, value) => {
        refuse(secretNameProblem(key))
        refuse(secretValueProblem(value))
        secretValues.set(key, value)
      },
      delete: async (key) => {
        refuse(secretNameProblem(key))
        secretValues.delete(key)
      },
    },
    users: {
      get: async (id) => (isUserId(id) ? (users.get(id) ?? null) : null),
      can: async () => false,
      search: async (viewerId, query, limit) => {
        refuse(userSearchProblem(query, limit))
        const viewer = users.get(viewerId)
        if (viewer === undefined) return []
        const text = query.trim().toLowerCase()
        const starts = (user: ComponentUserMatch) =>
          user.name.toLowerCase().startsWith(text) ||
          (user.email?.toLowerCase().startsWith(text) ?? false)
        return [...users.values()]
          .map((user) => ({ ...user, email: emailVisible(viewer, user.id) ? user.email : null }))
          .filter((user) => userMatches(user, query))
          .toSorted((a, b) => Number(starts(b)) - Number(starts(a)) || a.name.localeCompare(b.name))
          .slice(0, limit)
      },
      add: (user) => void users.set(user.id, user),
      remove: (id) => void users.delete(id),
    },
    http: {
      route: (method, path, handler, options) =>
        void routes.push(compile(method, path, handler, options?.maxBodyBytes ?? ROUTE_BODY)),
      hook: (method, path, handler, options) =>
        void hooks.push(compile(method, path, handler, options?.maxBodyBytes ?? HOOK_BODY)),
    },
    jobs: {
      handle: (jobName, handler, options) => {
        refuse(jobNameProblem(jobName))
        handlers.set(jobName, {
          run: handler,
          limitMs: Math.min(options?.timeLimitMs ?? JOB_MS, MAX_JOB_MS),
        })
      },
      enqueue: async (jobName, data, options?: ComponentJobOptions) => {
        refuse(jobNameProblem(jobName))
        if (
          options?.singletonKey !== undefined &&
          jobQueue.some((job) => job.singletonKey === options.singletonKey)
        )
          return
        jobQueue.push({
          name: jobName,
          data: JSON.parse(JSON.stringify(data ?? null)),
          startAfter: options?.startAfter?.getTime() ?? 0,
          singletonKey: options?.singletonKey,
          attempts: 0,
        })
      },
      schedule: async (jobName, cron) => {
        refuse(jobNameProblem(jobName))
        scheduled.push({ name: jobName, cron })
      },
    },
    events: {
      on: (type, handler) => {
        const list = eventHandlers.get(type) ?? []
        list.push(handler)
        eventHandlers.set(type, list)
      },
    },
    emit: async (event) => {
      for (const handler of eventHandlers.get(event.type) ?? []) await handler(event)
    },
    notifications: {
      send: async (notification) => {
        refuse(notificationProblem(notification))
        notifications.push(notification)
      },
    },
    sentNotifications: notifications,
    realtime: {
      publish: async (userId, topic, data) => {
        if (!isUserId(userId)) throw new Error("userId is not a member id")
        refuse(topicProblem(topic))
        refuse(realtimeDataProblem(data))
        published.push({
          userId,
          topic,
          data: data === undefined ? null : JSON.parse(JSON.stringify(data)),
        })
      },
    },
    search: { provide: (search) => void (provider = search) },
    trail: {
      record: async (entry) => {
        refuse(trailActionProblem(entry.action))
        trailEntries.push(entry)
      },
    },
    net: {
      resolvePublic: async (hostname) => {
        resolved.push(hostname)
        const addresses = dns.get(hostname.toLowerCase())
        if (addresses === undefined || addresses.length === 0) {
          throw Object.assign(new Error(`${hostname} does not resolve`), { code: "unresolved" })
        }
        if (!addresses.every(isPublicAddress)) {
          throw Object.assign(new Error(`${hostname} resolves to a private address`), {
            code: "not_public",
          })
        }
        return addresses
      },
    },
    secretValues,
    logs,
    published,
    trailEntries,
    dns,
    resolved,
    jobQueue,
    scheduled,
    call: async (user, method, path, init = {}) => {
      if ((await host.users.get(user.id)) === null) return new Response(null, { status: 403 })
      const found = dispatch(routes, method, path)
      if (found === null) return new Response("no route", { status: 404 })
      const req = request(`/api/components/mail${path}`, method, found.route.maxBodyBytes, init)
      if (req === null) return new Response(null, { status: 413 })
      return answer(() =>
        found.route.handler({ request: req, params: found.params, query: found.query, user }),
      )
    },
    callHook: async (method, path) => {
      const found = dispatch(hooks, method, path)
      if (found === null) return new Response("no route", { status: 404 })
      const req = request(`/hooks/mail${path}`, method, found.route.maxBodyBytes, {})!
      return answer(() =>
        found.route.handler({ request: req, params: found.params, query: found.query }),
      )
    },
    searchProvider: () => {
      const search = provider
      if (search === null) throw new Error("No search provider")
      // As the host runs it: cut off after 2 seconds, then at most `limit` hits.
      return async (input) =>
        (await withTimeout(() => search(input), SEARCH_MS)).slice(0, input.limit)
    },
    runJobs: async (options = {}) => {
      const errors: Array<unknown> = []
      const due = jobQueue.filter(
        (job) => options.ignoreDelay === true || job.startAfter <= Date.now(),
      )
      for (const job of due) jobQueue.splice(jobQueue.indexOf(job), 1)
      const run = async (job: Job) => {
        const handler = handlers.get(job.name)
        const controller = new AbortController()
        runningJobs.add(controller)
        try {
          if (handler === undefined) throw new Error(`No handler for job ${job.name}`)
          const running = handler.run(job.data, { signal: controller.signal })
          try {
            await withTimeout(() => running, handler.limitMs)
          } catch (error) {
            // As the host does: past the limit the signal aborts and the run keeps the slot until
            // it settles, for at most 4 more minutes.
            if (error instanceof TimedOut) {
              controller.abort(error)
              await withTimeout(() => running, JOB_GRACE_MS).catch(() => {})
            }
            throw error
          }
        } catch (error) {
          errors.push(error)
          job.attempts++
          if (job.attempts <= RETRIES) {
            job.startAfter = Date.now() + Math.min(30_000 * 2 ** (job.attempts - 1), 600_000)
            jobQueue.push(job)
          }
        } finally {
          runningJobs.delete(controller)
        }
      }
      // The host runs one job of a component at a time; tests of duplicate delivery ask for more.
      if (options.concurrent === true) await Promise.all(due.map(run))
      else for (const job of due) await run(job)
      return errors
    },
    abortJobs: () => {
      for (const controller of runningJobs) controller.abort(new Error("The component stopped"))
    },
    close: async () => {
      await sql.close()
      await admin.unsafe(`drop database if exists ${name} with (force)`)
      await admin.close()
    },
  }
  return host
}

/** A member with a real member id (a UUID), named `name`. */
export const member = (name: string, role: ComponentUser["role"] = "member"): ComponentUser => ({
  id: crypto.randomUUID(),
  name,
  email: `${name}@example.test`,
  role,
  locale: "en",
})
