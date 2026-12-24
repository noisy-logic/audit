/**
 * A `ServerHost` for tests: the component's own schema in a fresh Postgres database (migrations
 * applied as the app would), in-memory secrets that record every value, a route table that
 * dispatches requests as a signed-in member, jobs that run when the test says so (with retries on
 * rejection), and `resolvePublic` with the app's private-range rule over a fake DNS table.
 */
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type {
  ComponentEvent,
  ComponentJobOptions,
  ComponentMethod,
  ComponentNotification,
  ComponentQueries,
  ComponentRequest,
  ComponentSearchHit,
  ComponentUser,
  ComponentUserRequest,
  ServerHost,
} from "@audit/component-sdk/server"
import { isPublicAddress } from "@audit/infrastructure/address"
import { SQL } from "bun"

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit"
const migrations = join(import.meta.dir, "../../migrations")

interface Route {
  readonly method: ComponentMethod
  readonly pattern: RegExp
  readonly names: ReadonlyArray<string>
  readonly handler: (request: ComponentUserRequest) => Promise<Response>
}

interface Job {
  readonly name: string
  readonly data: unknown
  startAfter: number
  readonly singletonKey: string | undefined
  attempts: number
}

const compile = (method: ComponentMethod, path: string) => {
  const names: Array<string> = []
  const pattern = new RegExp(
    `^${path.replace(/:(\w+)/g, (_, name: string) => {
      names.push(name)
      return "([^/]+)"
    })}$`,
  )
  return { method, pattern, names }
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
  /** Runs every job due now (or all with `ignoreDelay`) once; rejections are queued again. */
  readonly runJobs: (options?: { readonly ignoreDelay?: boolean }) => Promise<Array<unknown>>
  readonly close: () => Promise<void>
}

const queries = (client: SQL): ComponentQueries => ({
  query: async <Row extends object>(text: string, params: ReadonlyArray<unknown> = []) =>
    (await client.unsafe(text, [...params])) as ReadonlyArray<Row>,
})

/** The route matching `path`, with its `:name` values and query. */
const dispatch = <R extends Omit<Route, "handler">>(
  table: ReadonlyArray<R>,
  method: ComponentMethod,
  path: string,
): { route: R; params: Record<string, string>; query: URLSearchParams } | null => {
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
  const routes: Array<Route> = []
  const hooks: Array<
    Omit<Route, "handler"> & { handler: (request: ComponentRequest) => Promise<Response> }
  > = []
  const handlers = new Map<string, (data: unknown) => Promise<void>>()
  const jobQueue: Array<Job> = []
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
      get: async (key) => secretValues.get(key) ?? null,
      set: async (key, value) => void secretValues.set(key, value),
      delete: async (key) => void secretValues.delete(key),
    },
    users: {
      get: async (id) => users.get(id) ?? null,
      can: async () => false,
      add: (user) => void users.set(user.id, user),
      remove: (id) => void users.delete(id),
    },
    http: {
      route: (method, path, handler) => void routes.push({ ...compile(method, path), handler }),
      hook: (method, path, handler) => void hooks.push({ ...compile(method, path), handler }),
    },
    jobs: {
      handle: (jobName, handler) => void handlers.set(jobName, handler),
      enqueue: async (jobName, data, options?: ComponentJobOptions) => {
        if (
          options?.singletonKey !== undefined &&
          jobQueue.some((job) => job.singletonKey === options.singletonKey)
        )
          return
        jobQueue.push({
          name: jobName,
          data: JSON.parse(JSON.stringify(data)),
          startAfter: options?.startAfter?.getTime() ?? 0,
          singletonKey: options?.singletonKey,
          attempts: 0,
        })
      },
      schedule: async (jobName, cron) => void scheduled.push({ name: jobName, cron }),
    },
    events: { on: (_type: string, _handler: (event: ComponentEvent) => Promise<void>) => {} },
    notifications: { send: async (notification) => void notifications.push(notification) },
    sentNotifications: notifications,
    realtime: {
      publish: async (userId, topic, data) => void published.push({ userId, topic, data }),
    },
    search: { provide: (search) => void (provider = search) },
    trail: { record: async (entry) => void trailEntries.push(entry) },
    net: {
      resolvePublic: async (hostname) => {
        resolved.push(hostname)
        const addresses = dns.get(hostname.toLowerCase())
        if (addresses === undefined || addresses.length === 0)
          throw new Error(`${hostname} does not resolve`)
        if (!addresses.every(isPublicAddress))
          throw new Error(`${hostname} resolves to a private address`)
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
      const found = dispatch(routes, method, path)
      if (found === null) return new Response("no route", { status: 404 })
      const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body))
      const request = new Request(`${url}/api/components/mail${path}`, {
        method,
        ...(body === undefined ? {} : { body }),
        headers:
          init.headers ?? (init.body === undefined ? {} : { "content-type": "application/json" }),
      })
      return found.route.handler({ request, params: found.params, query: found.query, user })
    },
    callHook: async (method, path) => {
      const found = dispatch(hooks, method, path)
      if (found === null) return new Response("no route", { status: 404 })
      return found.route.handler({
        request: new Request(`${url}/hooks/mail${path}`, { method }),
        params: found.params,
        query: found.query,
      })
    },
    searchProvider: () => {
      if (provider === null) throw new Error("No search provider")
      return provider
    },
    runJobs: async (options = {}) => {
      const errors: Array<unknown> = []
      const due = jobQueue.filter(
        (job) => options.ignoreDelay === true || job.startAfter <= Date.now(),
      )
      for (const job of due) jobQueue.splice(jobQueue.indexOf(job), 1)
      await Promise.all(
        due.map(async (job) => {
          try {
            await handlers.get(job.name)?.(job.data)
          } catch (error) {
            errors.push(error)
            job.attempts++
            jobQueue.push(job)
          }
        }),
      )
      return errors
    },
    close: async () => {
      await sql.close()
      await admin.unsafe(`drop database if exists ${name} with (force)`)
      await admin.close()
    },
  }
  return host
}

export const member = (id: string, role: ComponentUser["role"] = "member"): ComponentUser => ({
  id,
  name: id,
  email: `${id}@example.test`,
  role,
  locale: "en",
})
