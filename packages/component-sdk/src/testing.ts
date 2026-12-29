/**
 * `@audit/component-sdk/testing`: a `ServerHost` for fast component tests, without the app. It
 * applies the real host's rules where a component could get them wrong: the component's own
 * schema in a fresh Postgres database (its migrations applied as the app applies them), the
 * checks of `@audit/component-sdk/rules` on secrets, jobs, topics, realtime data, trail actions
 * and notifications, declared jobs, events and services only, member ids that must be real ids,
 * route bodies cut at their limit, routes answering 504 at 30 seconds, search cut off at 2
 * seconds, jobs run one at a time with the host's retries, `register` refusing I/O, hooks run in
 * the host's order with its fail policy, handles that only the host makes, and a check that what
 * the code registers is what the manifest declares.
 *
 * Core's services (items, tasks, docs, chat…) are kept in memory and recorded, for tests of what a
 * component asks of them; their authorization is the app's, so test that through the real server
 * (`@audit/component-sdk/testing/server`).
 */
import { AsyncLocalStorage } from "node:async_hooks"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { componentMayRun } from "@audit/domain/components/acting"
import { type Registered, contributionProblems } from "@audit/domain/components/contributions"
import { BEFORE_HOOK_MS, hookFailurePolicy } from "@audit/domain/components/hooks"
import { type ComponentManifest, componentSchemaName } from "@audit/domain/components/manifest"
import {
  type LinkCard,
  type LinkView,
  isLocalLinkKey,
  linkText,
  localizeCard,
  normalizeCard,
} from "@audit/domain/components/links"
import { settingValueProblem } from "@audit/domain/components/settings"
import { UserId } from "@audit/domain/ids"
import {
  hasCapability,
  isWorkspaceCapability,
  type WorkspaceCapability,
} from "@audit/domain/permissions"
import { isPublicAddress } from "@audit/infrastructure/address"
import { SQL } from "bun"
import { Schema } from "effect"
import {
  emailVisible,
  jobNameProblem,
  notificationProblem,
  realtimeDataProblem,
  secretNameProblem,
  secretValueProblem,
  topicProblem,
  trailActionProblem,
  userMatches,
  userSearchProblem,
} from "./rules.ts"
import type {
  Acting,
  BeforeHookName,
  BeforeHooks,
  ComponentEvent,
  ComponentEventOptions,
  ComponentJobContext,
  EventRef,
  ExtensionRef,
  ComponentMethod,
  ComponentNotification,
  ComponentQueries,
  ComponentRequest,
  ComponentSearchHit,
  ComponentServer,
  ComponentTransaction,
  ComponentUser,
  ComponentUserMatch,
  ComponentUserRequest,
  DocSummary,
  ItemReference,
  ItemTypeImpl,
  LinkProvider,
  AuthProviderDefinition,
  LinkResolution,
  TaskChangeOptions,
  Person,
  ProjectSummary,
  RankedItem,
  RealtimeAudience,
  ServerHost,
  ServiceRef,
  SettingsChange,
  SettingValue,
  TaskSummary,
  TransformerName,
  Transformers,
} from "./server.ts"

const adminUrl = process.env.TEST_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit"

const ROUTE_MS = 30_000
const SEARCH_MS = 2_000
const RESOLVE_MS = 2_000
const SERVICE_MS = 10_000
const JOB_MS = 2 * 60_000
const MAX_JOB_MS = 10 * 60_000
const JOB_GRACE_MS = 4 * 60_000
const ROUTE_BODY = 10 * 1024 * 1024
const HOOK_BODY = 1024 * 1024
const RETRIES = 5

interface Route<R> {
  readonly method: ComponentMethod
  readonly path: string
  readonly pattern: RegExp
  readonly names: ReadonlyArray<string>
  readonly maxBodyBytes: number
  readonly handler: (request: R) => Promise<Response>
}

export interface TestJob {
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
  return { method, path, pattern, names, maxBodyBytes, handler }
}

export interface LogEntry {
  readonly level: "info" | "warn" | "error"
  readonly message: string
  readonly details: unknown
}

/** What a core service was asked, in order. */
export interface ServiceCall {
  readonly service: string
  readonly method: string
  /** The person it acted as, `null` for the component itself or a read with no actor. */
  readonly as: string | null
  readonly args: ReadonlyArray<unknown>
}

export interface TestItem {
  readonly id: string
  readonly type: string
  title: string
  readonly parentId: string | null
  restricted: boolean
  readonly createdBy: string | null
  readonly createdAt: Date
  updatedAt: Date
  version: number
  deleted: boolean
  readonly grants: Map<string, string>
  /** What `host.items.text` answers for it; set it to stand for indexed text. */
  text: string
}

export interface TestHost extends ServerHost {
  /** The component's database, `null` for a dry host. */
  readonly sql: SQL
  readonly people: ServerHost["people"] & {
    readonly add: (user: ComponentUser) => void
    readonly remove: (id: string) => void
  }
  readonly secretValues: Map<string, string>
  /** People's secrets, by `<user id>:<name>`. */
  readonly userSecretValues: Map<string, string>
  /**
   * A person (or the workspace's admin, or a project's manager) changes a settings form, as the
   * host's settings page would: each value checked against its field, `null` clearing it; the
   * component's `onChange` handlers run after.
   */
  readonly changeSettings: (
    owner:
      | { readonly scope: "workspace" }
      | { readonly scope: "user"; readonly userId: string }
      | { readonly scope: "project"; readonly projectId: string },
    values: Readonly<Record<string, SettingValue | null>>,
  ) => Promise<void>
  /** The key the host records for an address, `<id>:<link id>:<key>`, or `null`. */
  readonly linkKey: (address: string) => string | null
  /**
   * The sign-in provider it registered (`host.auth.provider`), to call directly. Its `fetch` here
   * is plain `fetch` without redirects; the server's address rules are tested on the real server.
   */
  readonly signInProvider: () => AuthProviderDefinition | undefined
  /**
   * What `userId` sees of `keys` (as `linkKey` gives them), as the host resolves them: one call
   * per provider, cut off at 2 seconds, errors and missing answers hidden, cards cut to what the
   * interface shows and in the person's language (their `locale` among `people`, else English).
   * Nothing is cached here.
   */
  readonly resolveLinks: (
    userId: string,
    keys: ReadonlyArray<string>,
  ) => Promise<Readonly<Record<string, LinkView>>>
  /** The link picker, as the host runs it. */
  readonly searchLinks: (
    linkId: string,
    userId: string,
    query: string,
    limit?: number,
  ) => Promise<
    ReadonlyArray<{ readonly url: string; readonly key: string; readonly card: LinkCard }>
  >
  /** A person revokes one of its delegations, as from their delegations page. */
  readonly revokeDelegation: (delegationId: string) => Promise<void>
  /** Its `host.links.invalidate` and `invalidateViewer` calls, in order. */
  readonly invalidations: Array<{
    readonly link: string
    readonly viewer: string | null
    readonly keys: ReadonlyArray<string> | null
  }>
  readonly logs: Array<LogEntry>
  readonly sentNotifications: Array<ComponentNotification>
  readonly published: Array<{
    readonly audience: RealtimeAudience
    /** The person, for a push to one person. */
    readonly userId: string | null
    readonly topic: string
    readonly data: unknown
  }>
  readonly trailEntries: Array<{
    readonly action: string
    readonly userId: string | null
    readonly details: unknown
  }>
  /** Events the component published (`host.events.emit`), as `<id>:<name>`. */
  readonly emitted: Array<{ readonly type: string; readonly data: unknown }>
  /** Core service calls, for checking what the component asked core to do. */
  readonly calls: Array<ServiceCall>
  /** The items it made through `host.items`, by id. */
  readonly itemStore: Map<string, TestItem>
  /** Answers of the fake DNS; unknown names do not resolve. */
  readonly dns: Map<string, ReadonlyArray<string>>
  /** The outside servers `host.net.fetch` reaches, by origin; any other does not resolve. */
  readonly remote: Map<string, (request: Request) => Response | Promise<Response>>
  readonly resolved: Array<string>
  /** A handle for a member, as a route gets one in `request.person`. */
  readonly personFor: (userId: string) => Person
  /**
   * A member's handle as another component's service call hands it over (`assistant: true` for
   * one made with `person.assistant()` there): an assistant handle that crossed needs no
   * `assistant` permission in this component, as on the server.
   */
  readonly crossedPersonFor: (userId: string, options?: { readonly assistant?: boolean }) => Person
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
  readonly callHook: (
    method: ComponentMethod,
    path: string,
    init?: RequestInit,
  ) => Promise<Response>
  /** Its search provider as the host runs it: cut off after 2 seconds, then at `limit`. */
  readonly searchProvider: () => (input: {
    userId: string
    text: string
    limit: number
  }) => Promise<ReadonlyArray<ComponentSearchHit>>
  /**
   * What it tells the interface of `userId` at start, as `GET /api/components` carries it: JSON,
   * `null` without `host.http.availability`, cut off after 2 seconds.
   */
  readonly availability: (userId: string) => Promise<unknown>
  /** Its ranker, as core calls it. */
  readonly ranker: () => (input: {
    userId: string
    text: string
    limit: number
  }) => Promise<ReadonlyArray<RankedItem>>
  readonly jobQueue: Array<TestJob>
  readonly scheduled: Array<{ readonly name: string; readonly cron: string }>
  /**
   * Runs every job due now (or all with `ignoreDelay`) once, one at a time as the host does; a
   * rejected job is retried up to five times, 30 seconds later and doubling.
   */
  readonly runJobs: (options?: {
    readonly ignoreDelay?: boolean
    readonly concurrent?: boolean
  }) => Promise<Array<unknown>>
  /** Aborts the signal of every running job, as stopping the component does. */
  readonly abortJobs: () => void
  /**
   * Delivers an event to the component's handlers of its type, durable ones too (the host would
   * deliver those from the outbox, at least once).
   */
  readonly emit: (event: Omit<ComponentEvent, "id"> & { readonly id?: string }) => Promise<void>
  /** Runs the component's before-hooks for `name` as the host does; a veto rejects. */
  readonly runHook: <K extends BeforeHookName>(
    name: K,
    input: BeforeHooks[K]["input"],
    userId?: string | null,
  ) => Promise<BeforeHooks[K]["result"]>
  readonly runTransformer: <K extends TransformerName>(
    name: K,
    value: Transformers[K],
  ) => Promise<Transformers[K]>
  /** The routes its item type gives for `ids`, as core asks for them. */
  readonly itemRoutes: (
    type: string,
    ids: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<{ readonly id: string; readonly href: string | null }>>
  /** Offers a service the component requires or uses, as its provider would. */
  readonly provideService: <T extends object>(ref: ServiceRef<T>, impl: T) => void
  /** Stops offering it: calls reject with `ServiceUnavailable`. */
  readonly withdrawService: (id: string) => void
  /**
   * Implements one of the component's own extension points as another component would: what
   * `host.services.implementations(ref)` lists, under `componentId`.
   */
  readonly provideImplementation: <I extends object>(
    ref: ExtensionRef<I>,
    componentId: string,
    impl: I,
  ) => void
  /** That component stops: its implementation leaves the list and its calls reject. */
  readonly withdrawImplementation: (service: string, componentId: string) => void
  /** What the component itself implements of another's extension point (`implement`). */
  readonly implementation: <I extends object>(ref: ExtensionRef<I>) => I
  readonly runCommand: (name: string, args?: ReadonlyArray<string>) => Promise<Array<string>>
  /** Runs its demo data as `ownerId`, the workspace's owner, who must be among `people`. */
  readonly runSeeds: (ownerId: string) => Promise<void>
  /** What it adds to `userId`'s export of their data (`host.people.exports`). */
  readonly personalExport: (userId: string) => Promise<Readonly<Record<string, unknown>>>
  /**
   * Runs `register` then `activate` as the host does, and fails as the host would when what it
   * registered differs from the manifest. Returns its stop function.
   */
  readonly start: (server: ComponentServer) => Promise<() => Promise<void>>
  /** What it registered so far, as the manifest check sees it. */
  readonly registered: () => Registered
  readonly close: () => Promise<void>
}

class TimedOut extends Error {}

const withTimeout = <A>(work: () => Promise<A>, ms: number): Promise<A> => {
  const late = Promise.withResolvers<never>()
  const timer = setTimeout(() => late.reject(new TimedOut(`took longer than ${ms} ms`)), ms)
  return Promise.race([Promise.resolve().then(work), late.promise]).finally(() =>
    clearTimeout(timer),
  )
}

class ServiceUnavailable extends Error {
  readonly code = "service_unavailable"
  constructor(readonly service: string) {
    super(`The service ${service} is not available: its provider is not running`)
  }
}

/** A handler's answer as the host gives it: 504 after the route limit, 500 when it throws. */
const answer = async (handler: () => Promise<Response>): Promise<Response> => {
  try {
    return await withTimeout(handler, ROUTE_MS)
  } catch (error) {
    return new Response(null, { status: error instanceof TimedOut ? 504 : 500 })
  }
}

/**
 * `response` whose body aborts `access` once read to the end or cancelled, at once without one,
 * and ends when `access` is aborted first, as the server ends a stream when the hold ends.
 */
const endingWith = (response: Response, access: AbortController): Response => {
  const source = response.body
  if (source === null) {
    access.abort()
    return response
  }
  const reader = source.getReader()
  // Reads only what the caller reads (no read-ahead), and a body that fails fails for the caller
  // too, instead of ending as if it were complete.
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        access.signal.addEventListener(
          "abort",
          () => {
            try {
              controller.close()
            } catch {
              // Already cancelled by the reader, or failed.
            }
            void reader.cancel().catch(() => undefined)
          },
          { once: true },
        )
      },
      async pull(controller) {
        const chunk = await reader.read().catch((error: unknown) => {
          if (!access.signal.aborted) controller.error(error)
          access.abort()
          return undefined
        })
        if (chunk === undefined || access.signal.aborted) return
        if (chunk.done) access.abort()
        else controller.enqueue(chunk.value)
      },
      cancel(reason) {
        access.abort()
        return reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
  return new Response(body, response)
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

/** Where the test host keeps one form's values. */
const settingsOwnerKey = (scope: string, ownerId: string) => `${scope}:${ownerId}:`

export interface TestHostOptions {
  readonly manifest: ComponentManifest
  /** Folder of its migrations; none applied without it. */
  readonly migrations?: string
  readonly url?: string
  /** `false`: no database at all, every query answers no rows (for `checkContributions`). */
  readonly database?: boolean
  /** The audit version it sees. */
  readonly version?: string
}

/**
 * Which transaction the code running now is inside, if any: set only for the transaction body
 * and the work it starts, never for work started before or after it.
 */
const inTransaction = new AsyncLocalStorage<string>()

/**
 * Refuses a network call inside a transaction. On the server the transaction holds a database
 * connection while the call waits, and a few such waits can take every connection.
 */
const refuseInTransaction = (call: string) => {
  const where = inTransaction.getStore()
  if (where === undefined) return
  throw new Error(
    `${call} inside ${where}: the transaction holds a database connection while the call waits, ` +
      "and a few such waits can stop the whole server. Call it before or after the transaction " +
      "(docs/components/server-api.md, Store data).",
  )
}

let guardedFetch: typeof fetch | undefined

/**
 * `fetch` refuses inside a test host's transaction and behaves as before everywhere else. Each
 * transaction asks for it: a test may have put its own `fetch` in place, or the original back.
 */
const guardFetch = () => {
  if (globalThis.fetch === guardedFetch) return
  const original = globalThis.fetch
  guardedFetch = Object.assign((...args: Parameters<typeof fetch>) => {
    try {
      refuseInTransaction("fetch")
    } catch (error) {
      return Promise.reject(error)
    }
    return original(...args)
  }, original)
  globalThis.fetch = guardedFetch
}

/** Runs a transaction's body, with network calls refused for it and the work it starts. */
const insideTransaction = <A>(name: string, body: () => A): A => {
  guardFetch()
  return inTransaction.run(name, body)
}

/**
 * Core's extensions (pgvector's `halfvec`, `pg_trgm`) and the tables a component's migration may
 * reference (calendar's keys to people, items, projects and teams), with only their ids: the
 * people this host knows and the items it made. Projects and teams are never in memory, so theirs
 * stay empty.
 */
const CORE_TABLES = `
  create extension if not exists vector schema public;
  create extension if not exists pg_trgm schema public;
  create table public."user" (id uuid primary key);
  create table public.entities (id uuid primary key);
  create table public.projects (id uuid primary key);
  create table public.teams (id uuid primary key);
`

/** A test host for the component `manifest` describes, with a database of its own. */
export const createTestHost = async (options: TestHostOptions): Promise<TestHost> => {
  const manifest = options.manifest
  const id = manifest.id
  const contributes = manifest.contributes ?? {}
  const url = options.url ?? "https://app.example.test"
  const schema = componentSchemaName(id)
  const withDatabase = options.database !== false
  const name = `component_test_${Bun.randomUUIDv7().replaceAll("-", "")}`
  const admin = withDatabase ? new SQL(adminUrl) : null
  let sql: SQL
  if (admin !== null) {
    await admin.unsafe(`create database ${name}`)
    await admin.unsafe(`alter database ${name} set search_path to ${schema}, public`)
    const databaseUrl = new URL(adminUrl)
    databaseUrl.pathname = `/${name}`
    sql = new SQL(databaseUrl.toString(), { max: 8 })
    await sql.unsafe(`create schema ${schema}`)
    // The core tables a migration may name in a foreign key, holding the ids of the people and
    // items this host knows (`CORE_TABLES`).
    await sql.unsafe(CORE_TABLES)
    if (options.migrations !== undefined) {
      for (const file of (await readdir(options.migrations))
        .filter((entry) => entry.endsWith(".sql"))
        .toSorted()) {
        await sql.unsafe(await Bun.file(join(options.migrations, file)).text())
      }
    }
  } else {
    sql = new Proxy({} as SQL, {
      get: () => () => Promise.resolve([]),
    })
  }

  /** `running` once `start` checked its registrations against the manifest. */
  let phase: "register" | "active" | "running" = "active"
  /** After `start`, a registration the manifest does not declare is refused, as on the server. */
  const lateUndeclared = (what: string, declared: boolean) => {
    if (phase === "running" && !declared) {
      throw new Error(`${what} after activate is not declared in its manifest`)
    }
  }
  let signIn: AuthProviderDefinition | undefined
  const users = new Map<string, ComponentUser>()
  const secretValues = new Map<string, string>()
  const userSecretValues = new Map<string, string>()
  const settingValues = new Map<string, SettingValue>()
  const settingsHandlers: Array<(change: SettingsChange) => void | Promise<void>> = []
  const linkProviders = new Map<string, LinkProvider>()
  const invalidations: TestHost["invalidations"] = []
  const logs: Array<LogEntry> = []
  const notifications: Array<ComponentNotification> = []
  const published: TestHost["published"] = []
  const trailEntries: TestHost["trailEntries"] = []
  const emitted: TestHost["emitted"] = []
  const calls: Array<ServiceCall> = []
  const itemStore = new Map<string, TestItem>()
  const routes: Array<Route<ComponentUserRequest>> = []
  const hooks: Array<Route<ComponentRequest>> = []
  const handlers = new Map<
    string,
    { run: (data: unknown, context: ComponentJobContext) => Promise<void>; limitMs: number }
  >()
  const eventHandlers = new Map<
    string,
    Array<{ handler: (event: ComponentEvent<never>) => Promise<void>; durable: boolean }>
  >()
  const beforeHooks: Array<{
    name: BeforeHookName
    priority: number
    handler: (input: never, context: never) => Promise<unknown>
  }> = []
  const transformers = new Map<string, (value: never, context: never) => Promise<unknown>>()
  const provided = new Map<string, object>()
  const external = new Map<string, object>()
  const implemented = new Map<string, object>()
  /** Fake implementations of its own extension points, by service, then by component. */
  const implementers = new Map<string, Map<string, object>>()
  const itemTypes = new Map<string, ItemTypeImpl>()
  const cli = new Map<
    string,
    (args: ReadonlyArray<string>, io: { readonly print: (line: string) => void }) => Promise<void>
  >()
  const seeds: Array<(owner: Person) => Promise<void>> = []
  const exportHandlers: Array<(userId: string) => Promise<Readonly<Record<string, unknown>>>> = []
  const delegations = new Map<
    string,
    { userId: string; purpose: string; createdAt: Date; revokedAt: Date | null }
  >()
  const revokedHandlers: Array<
    (revoked: { readonly delegationId: string; readonly userId: string }) => void | Promise<void>
  > = []
  /** A revocation, by the person or the component; its handlers run after. */
  const revokeDelegation = async (delegationId: string) => {
    const found = delegations.get(delegationId)
    if (found === undefined || found.revokedAt !== null) return
    found.revokedAt = new Date()
    for (const handler of revokedHandlers) await handler({ delegationId, userId: found.userId })
  }
  const jobQueue: Array<TestJob> = []
  const runningJobs = new Set<AbortController>()
  const scheduled: Array<{ name: string; cron: string }> = []
  const dns = new Map<string, ReadonlyArray<string>>()
  const remote = new Map<string, (request: Request) => Response | Promise<Response>>()
  /** Refuses what the manifest did not ask for, as the server does. */
  const requirePermission = (
    permission: ComponentManifest["permissions"][number],
    what: string,
  ) => {
    if (!manifest.permissions.includes(permission)) {
      throw new Error(`${what} needs the ${permission} permission in the manifest`)
    }
  }
  const resolved: Array<string> = []
  /** A handle, and where it came from: a request's `signal` or a delegation, as on the server. */
  const handles = new WeakMap<
    object,
    {
      userId: string | null
      assistant: boolean
      signal?: AbortSignal
      delegationId?: string
      /** An assistant handle another component made: its permission was checked there. */
      crossed?: boolean
    }
  >()
  let provider:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<ComponentSearchHit>>)
    | undefined
  let rankFn:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<RankedItem>>)
    | undefined
  let availabilityFn: ((userId: string) => Promise<unknown>) | undefined

  /** I/O, which `register` may not do. */
  /** Rows of `public."user"` for people added since the last call, written before any other. */
  let mirrored: Promise<unknown> = Promise.resolve()
  const mirror = (text: string, params: ReadonlyArray<unknown>) => {
    if (!withDatabase) return
    mirrored = mirrored.then(() => sql.unsafe(text, [...params]))
  }

  const io = <A>(work: () => Promise<A>): Promise<A> =>
    phase === "register"
      ? Promise.reject(new Error(`${id} called the host during register; do that in activate`))
      : mirrored.then(work)

  const person = (
    userId: string,
    assistant = false,
    origin: { signal?: AbortSignal; delegationId?: string } = {},
    crossed = false,
  ): Person => {
    const handle: Person = Object.freeze({
      kind: assistant ? ("assistant" as const) : ("person" as const),
      userId,
      assistant: () => person(userId, true, origin, assistant && crossed),
    })
    handles.set(handle, { userId, assistant, ...origin, crossed: assistant && crossed })
    return handle
  }
  const self: Acting = Object.freeze({ kind: "component" as const, userId: null })
  handles.set(self, { userId: null, assistant: false })

  /** The person behind a handle the host made, checked to be an active member. */
  const actingAs = (acting: Acting, command?: string): string | null => {
    const handle = handles.get(acting)
    if (handle === undefined)
      throw new Error("Act through request.person, a delegation or host.self")
    if (
      command !== undefined &&
      handle.userId !== null &&
      !componentMayRun(handle.userId, handle.assistant, command)
    ) {
      throw new Error(`Components may not run ${command}`)
    }
    if (handle.assistant && handle.crossed !== true) {
      requirePermission("assistant", "Acting as the assistant")
    }
    if (handle.signal?.aborted === true) {
      throw new Error(
        "This person's handle ended with the request it came from (the response ended, or their session or access did)",
      )
    }
    if (
      handle.delegationId !== undefined &&
      delegations.get(handle.delegationId)?.revokedAt !== null
    ) {
      throw new Error("The delegation was revoked")
    }
    if (handle.userId !== null && !users.has(handle.userId)) {
      throw new Error("That person is no longer an active member")
    }
    return handle.userId
  }
  const record = (
    service: string,
    method: string,
    as: string | null,
    args: ReadonlyArray<unknown>,
  ) => calls.push({ service, method, as, args })

  const declaredJob = (jobName: string) => {
    refuse(jobNameProblem(jobName))
    if (!(contributes.jobs ?? []).some((job) => job.name === jobName)) {
      throw new Error(`Job ${jobName} is not declared in contributes.jobs`)
    }
  }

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
    return body === undefined
      ? new Request(`${url}${path}`, { method, headers })
      : new Request(`${url}${path}`, {
          method,
          headers,
          body: body as NonNullable<RequestInit["body"]>,
        })
  }

  const serviceProxy = <T extends object>(
    service: string,
    target: () => object | undefined = () => external.get(service),
  ): T =>
    new Proxy({} as T, {
      get: (_target, property) => {
        if (property === "then" || typeof property !== "string") return undefined
        return async (...args: ReadonlyArray<unknown>) => {
          const impl = target() as Record<string, unknown> | undefined
          if (impl === undefined) throw new ServiceUnavailable(service)
          const method = impl[property]
          if (typeof method !== "function")
            throw new Error(`${service} has no function ${property}`)
          return withTimeout(() => method.apply(impl, args) as Promise<unknown>, SERVICE_MS)
        }
      },
    })

  /**
   * Whether `userId` reads `item`, as core decides: their own grant; a restricted item only so or
   * as its creator; one outside any project (a person's calendar) only so; anything else as its
   * parent, and every member reads what sits in a project (no projects are kept in memory).
   */
  const readsItem = (userId: string, item: TestItem): boolean => {
    if (item.grants.has(userId)) return true
    if (item.restricted) return item.createdBy === userId
    if (item.parentId === null) return false
    const parent = itemStore.get(item.parentId)
    return parent === undefined || readsItem(userId, parent)
  }

  const items = {
    create: async (acting: Acting, input: Parameters<ServerHost["items"]["create"]>[1]) =>
      io(async () => {
        const as = actingAs(acting)
        if (!(contributes.itemTypes ?? []).some((type) => type.name === input.type)) {
          throw new Error(`${input.type} is not among contributes.itemTypes`)
        }
        const kept = input.creatorOf === undefined ? undefined : itemStore.get(input.creatorOf)
        if (input.creatorOf !== undefined && (kept === undefined || kept.deleted)) {
          throw Object.assign(new Error(`No item ${input.creatorOf}`), { _tag: "NotFound" })
        }
        const itemId = crypto.randomUUID()
        if (withDatabase) await sql`insert into public.entities (id) values (${itemId})`
        itemStore.set(itemId, {
          id: itemId,
          type: input.type,
          title: input.title,
          parentId: input.parentId,
          restricted: input.restricted ?? false,
          createdBy: kept === undefined ? as : kept.createdBy,
          createdAt: new Date(),
          updatedAt: new Date(),
          version: 1,
          deleted: false,
          grants: new Map(),
          text: "",
        })
        record("items", "create", as, [input])
        return itemId
      }),
    update: async (
      acting: Acting,
      itemId: string,
      patch: { title?: string; restricted?: boolean },
      updateOptions?: { readonly version?: number },
    ) =>
      io(async () => {
        const item = itemStore.get(itemId)
        if (item === undefined || item.deleted) throw new Error(`No item ${itemId}`)
        if (updateOptions?.version !== undefined && updateOptions.version !== item.version) {
          throw Object.assign(new Error("It changed since it was loaded"), { _tag: "Conflict" })
        }
        if (patch.title !== undefined) item.title = patch.title
        if (patch.restricted !== undefined) item.restricted = patch.restricted
        item.version += 1
        item.updatedAt = new Date()
        record("items", "update", actingAs(acting), [itemId, patch])
        await recheckHolds()
        return item.version
      }),
    remove: async (acting: Acting, itemId: string) =>
      io(async () => {
        const item = itemStore.get(itemId)
        if (item === undefined) throw new Error(`No item ${itemId}`)
        // As core: what lies under it goes with it (an event with its calendar).
        const removed = new Set([item])
        for (let grew = true; grew;) {
          grew = false
          for (const candidate of itemStore.values()) {
            const parent =
              candidate.parentId === null ? undefined : itemStore.get(candidate.parentId)
            if (parent === undefined || removed.has(candidate) || !removed.has(parent)) continue
            removed.add(candidate)
            grew = true
          }
        }
        for (const found of removed) found.deleted = true
        record("items", "remove", actingAs(acting, "component.item.delete"), [itemId])
        await recheckHolds()
      }),
    grant: async (
      acting: Acting,
      itemId: string,
      to: { readonly userId: string } | { readonly teamId: string },
      role: string,
    ) =>
      io(async () => {
        const item = itemStore.get(itemId)
        if (item === undefined) throw new Error(`No item ${itemId}`)
        item.grants.set("userId" in to ? to.userId : to.teamId, role)
        record("items", "grant", actingAs(acting, "component.item.grant"), [itemId, to, role])
      }),
    revoke: async (
      acting: Acting,
      itemId: string,
      from: { readonly userId: string } | { readonly teamId: string },
    ) =>
      io(async () => {
        itemStore.get(itemId)?.grants.delete("userId" in from ? from.userId : from.teamId)
        record("items", "revoke", actingAs(acting, "component.item.revoke"), [itemId, from])
        await recheckHolds()
      }),
    get: async (userId: string, itemId: string) => {
      const [readable] = await items.readable(userId, [itemId])
      const item = readable === undefined ? undefined : itemStore.get(itemId)
      return item === undefined
        ? null
        : {
            id: item.id,
            type: item.type,
            title: item.title,
            parentId: item.parentId,
            projectId: null,
          }
    },
    /** In memory: its own declared types, the only ones it holds items of. */
    types: async () =>
      io(async () =>
        (contributes.itemTypes ?? []).map((type) => ({
          type: type.name,
          componentId: id,
          container: type.container ?? false,
          linkable: type.linkable ?? true,
          searchable: type.searchable ?? false,
        })),
      ),
    /** In memory: its own items the person reads, by `types`, `under` and change time. */
    list: async (userId: string, query: Parameters<ServerHost["items"]["list"]>[1]) => {
      const limit = query.limit ?? 500
      const under = (item: TestItem): boolean => {
        const parent = item.parentId === null ? undefined : itemStore.get(item.parentId)
        return parent !== undefined && (parent.id === query.under || under(parent))
      }
      const readable = new Set(await items.readable(userId, [...itemStore.keys()]))
      const [afterAt, afterId] = query.after?.split("_") ?? []
      const matching = [...itemStore.values()]
        .filter(
          (item) =>
            readable.has(item.id) &&
            query.types.includes(item.type) &&
            query.projectId === undefined &&
            query.tag === undefined &&
            (query.under === undefined || under(item)) &&
            (query.updatedFrom === undefined || item.updatedAt >= query.updatedFrom) &&
            (query.updatedTo === undefined || item.updatedAt < query.updatedTo) &&
            (afterAt === undefined ||
              item.updatedAt.toISOString() < afterAt ||
              (item.updatedAt.toISOString() === afterAt && item.id < (afterId ?? ""))),
        )
        .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? 1 : -1))
      const page = matching.slice(0, limit)
      const last = page.at(-1)
      return {
        items: await items.describe(
          userId,
          page.map((item) => item.id),
        ),
        next:
          matching.length > limit && last !== undefined
            ? `${last.updatedAt.toISOString()}_${last.id}`
            : null,
      }
    },
    /** In memory: its own items the person reads, with the routes its item types give. */
    describe: async (userId: string, itemIds: ReadonlyArray<string>) => {
      const readable = await items.readable(userId, itemIds)
      const found = readable.flatMap((itemId) => {
        const item = itemStore.get(itemId)
        return item === undefined ? [] : [item]
      })
      const routed = new Map<string, { href: string | null; startsAt?: Date | string }>()
      for (const type of new Set(found.map((item) => item.type))) {
        const impl = itemTypes.get(type)
        if (impl === undefined) continue
        const ids = found.filter((item) => item.type === type).map((item) => item.id)
        for (const route of await impl.routes(ids)) routed.set(route.id, route)
      }
      return found.map((item) => {
        const route = routed.get(item.id)
        return {
          id: item.id,
          type: item.type,
          title: item.title,
          parentId: item.parentId,
          projectId: null,
          href: route?.href ?? null,
          startsAt: route?.startsAt === undefined ? null : new Date(route.startsAt),
          updatedAt: item.updatedAt,
        }
      })
    },
    /** In memory: its creator, its grantees, and everyone unless it is restricted. */
    readable: async (userId: string, itemIds: ReadonlyArray<string>) =>
      io(async () =>
        itemIds.filter((itemId) => {
          const item = itemStore.get(itemId)
          return item !== undefined && !item.deleted && users.has(userId) && readsItem(userId, item)
        }),
      ),
    /** Its own items only: the test host holds no one else's. */
    text: async (itemIds: ReadonlyArray<string>) =>
      io(async () => {
        requirePermission("content.read_all", "host.items.text")
        return itemIds.flatMap((itemId) => {
          const item = itemStore.get(itemId)
          return item === undefined
            ? []
            : [
                {
                  id: item.id,
                  type: item.type,
                  title: item.title,
                  text: item.text,
                  parentId: item.parentId,
                  projectId: null,
                  restricted: item.restricted,
                  deleted: item.deleted,
                  replies: [],
                },
              ]
        })
      }),
    scan: async (page: { readonly after: string | null; readonly limit: number }) =>
      io(async () => {
        requirePermission("content.read_all", "host.items.scan")
        if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 1000) {
          throw Object.assign(new Error("limit is 1 to 1000"), { _tag: "ValidationError" })
        }
        return [...itemStore.values()]
          .filter((item) => !item.deleted && (page.after === null || item.id > page.after))
          .toSorted((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, page.limit)
          .map((item) => ({ id: item.id, type: item.type }))
      }),
    /** `text` kept to what the person may read; `readable` already leaves deleted items out. */
    textFor: async (userId: string, itemIds: ReadonlyArray<string>) => {
      const texts = await items.text(itemIds)
      const readable = new Set(await items.readable(userId, itemIds))
      return texts.filter((item) => !item.deleted && readable.has(item.id))
    },
    record: async (
      acting: Acting,
      itemId: string,
      action: string,
      details: Readonly<Record<string, unknown>> = {},
    ) =>
      io(async () => {
        // As core: a deleted item's history takes nothing more.
        const item = itemStore.get(itemId)
        if (item === undefined || item.deleted) {
          throw Object.assign(new Error(`No item ${itemId}`), { _tag: "NotFound" })
        }
        trailEntries.push({
          action: `${id}.${action}`,
          userId: actingAs(acting, "component.item.record"),
          details: { itemId, ...details },
        })
      }),
    reindex: async (itemIds: ReadonlyArray<string>) =>
      io(async () => void record("items", "reindex", null, [itemIds])),
    /** Every person of the host who reads `itemId` reads each kept id too. */
    sharedWithReadersOf: async (itemId: string, itemIds: ReadonlyArray<string>) =>
      io(async () => {
        requirePermission("content.read_all", "host.items.sharedWithReadersOf")
        const audience = itemStore.get(itemId)
        if (audience === undefined || audience.deleted) return []
        const readers = [...users.keys()].filter((userId) => readsItem(userId, audience))
        return [...new Set(itemIds)].filter((candidate) => {
          const item = itemStore.get(candidate)
          return (
            item !== undefined &&
            !item.deleted &&
            readers.every((userId) => readsItem(userId, item))
          )
        })
      }),
    titled: async (type: string, titles: ReadonlyArray<string>) =>
      io(async () => {
        if (titles.length > 100) throw new Error("At most 100 titles per call")
        const wanted = new Set(titles)
        return [...itemStore.values()].flatMap((item) =>
          item.type === type && !item.deleted && wanted.has(item.title.toLowerCase())
            ? [{ id: item.id, title: item.title }]
            : [],
        )
      }),
    details: async (itemIds: ReadonlyArray<string>) =>
      io(async () =>
        itemIds.flatMap((itemId) => {
          const item = itemStore.get(itemId)
          return item === undefined
            ? []
            : [
                {
                  id: item.id,
                  type: item.type,
                  title: item.title,
                  parentId: item.parentId,
                  projectId: null,
                  restricted: item.restricted,
                  version: item.version,
                  createdBy: item.createdBy,
                  createdAt: item.createdAt,
                  updatedAt: item.updatedAt,
                  deleted: item.deleted,
                },
              ]
        }),
      ),
  }

  /** In memory: what it set, by item and kind (`host.references.set`). */
  const setReferences = {
    set: async (
      acting: Acting,
      itemId: string,
      kind: "scheduled_for",
      targetIds: ReadonlyArray<string>,
    ) =>
      io(async () => void record("references", "set", actingAs(acting), [itemId, kind, targetIds])),
  }

  /** Open requests that named items (`endWhenUnreadable`): each ends once its person loses one. */
  const holds = new Set<{ userId: string; itemIds: Set<string>; access: AbortController }>()
  const recheckHolds = async () => {
    for (const hold of holds) {
      if (hold.itemIds.size === 0) continue
      const readable = await items.readable(hold.userId, [...hold.itemIds])
      if (readable.length < hold.itemIds.size) hold.access.abort()
    }
  }

  /** Refuses a reason the server would: a link of a provider it did not declare, or a bad key. */
  const declaredReason = (changeOptions: TaskChangeOptions | undefined) => {
    const link = changeOptions?.reason?.link
    if (link === undefined) return
    declaredLink(link.id)
    if (!isLocalLinkKey(link.key)) {
      throw new Error("A link key is 1 to 300 printable characters")
    }
  }

  const tasks: ServerHost["tasks"] = {
    get: async (userId, taskId) => io(async () => (record("tasks", "get", userId, [taskId]), null)),
    due: async (userId, window) =>
      io(async () => (record("tasks", "due", userId, [window]), [] as Array<TaskSummary>)),
    findByRef: async (userId, ref) =>
      io(async () => (record("tasks", "findByRef", userId, [ref]), null)),
    columns: async (userId, boardId) =>
      io(async () => (record("tasks", "columns", userId, [boardId]), null)),
    create: async (acting, input) =>
      io(async () => {
        record("tasks", "create", actingAs(acting), [input])
        return {
          id: crypto.randomUUID(),
          ref: `test#${calls.filter((call) => call.method === "create").length}`,
          number: calls.filter((call) => call.method === "create").length,
          title: input.title,
          projectId: crypto.randomUUID(),
          boardId: input.boardId,
          columnId: input.columnId ?? crypto.randomUUID(),
          done: false,
          priority: "none",
          dueAt: input.dueAt ?? null,
          assignees: [...(input.assignees ?? [])],
          updatedAt: new Date(),
        } satisfies TaskSummary
      }),
    update: async (acting, taskId, patch, changeOptions) =>
      io(async () => {
        declaredReason(changeOptions)
        record("tasks", "update", actingAs(acting), [
          taskId,
          patch,
          ...(changeOptions === undefined ? [] : [changeOptions]),
        ])
        return {
          id: taskId,
          ref: "test#1",
          number: 1,
          title: patch.title ?? "",
          projectId: "",
          boardId: "",
          columnId: "",
          done: false,
          priority: "none",
          dueAt: patch.dueAt ?? null,
          assignees: [...(patch.assignees ?? [])],
          updatedAt: new Date(),
        } satisfies TaskSummary
      }),
    move: async (acting, taskId, columnId, changeOptions) =>
      io(async () => {
        declaredReason(changeOptions)
        record("tasks", "move", actingAs(acting), [
          taskId,
          columnId,
          ...(changeOptions === undefined ? [] : [changeOptions]),
        ])
        return {
          id: taskId,
          ref: "test#1",
          number: 1,
          title: "",
          projectId: "",
          boardId: "",
          columnId,
          done: false,
          priority: "none",
          dueAt: null,
          assignees: [],
          updatedAt: new Date(),
        } satisfies TaskSummary
      }),
    comment: async (acting, taskId, markdown) =>
      io(async () => {
        record("tasks", "comment", actingAs(acting), [taskId, markdown])
        return { id: crypto.randomUUID() }
      }),
    list: async (userId, query) =>
      io(async () => (record("tasks", "list", userId, [query]), [] as Array<TaskSummary>)),
    link: async (acting, taskId, targetId, kind) =>
      io(
        async () =>
          void record("tasks", "link", actingAs(acting, "task.link"), [taskId, targetId, kind]),
      ),
  }

  const docs: ServerHost["docs"] = {
    get: async (userId, docId) => io(async () => (record("docs", "get", userId, [docId]), null)),
    create: async (acting, input) =>
      io(async () => {
        record("docs", "create", actingAs(acting), [input])
        return {
          id: crypto.randomUUID(),
          title: input.title,
          parentId: input.parentId,
          projectId: null,
        } satisfies DocSummary
      }),
    rename: async (acting, docId, title) =>
      io(async () => {
        record("docs", "rename", actingAs(acting), [docId, title])
        return { id: docId, title, parentId: "", projectId: null } satisfies DocSummary
      }),
    content: async (userId, docId) =>
      io(async () => (record("docs", "content", userId, [docId]), null)),
    edit: async (acting, docId, input) =>
      io(async () => {
        record("docs", "edit", actingAs(acting, "doc.edit.apply"), [docId, input])
        return { id: docId, title: "", parentId: "", projectId: null } satisfies DocSummary
      }),
    comment: async (acting, docId, input) =>
      io(async () => {
        record("docs", "comment", actingAs(acting, "doc.comment.create"), [docId, input])
        return { id: crypto.randomUUID() }
      }),
    paragraph: async (userId, docId, quote) =>
      io(async () => (record("docs", "paragraph", userId, [docId, quote]), null)),
    editParagraph: async (acting, docId, input) =>
      io(
        async () =>
          void record("docs", "editParagraph", actingAs(acting, "doc.upkeep.apply"), [
            docId,
            input,
          ]),
      ),
    unlinkedMentions: async (userId, docId) =>
      io(async () => (record("docs", "unlinkedMentions", userId, [docId]), null)),
    linkMention: async (acting, docId, sourceId) =>
      io(
        async () =>
          void record("docs", "linkMention", actingAs(acting, "doc.mention.link"), [
            docId,
            sourceId,
          ]),
      ),
  }

  const chat: ServerHost["chat"] = {
    get: async (userId, messageId) =>
      io(async () => (record("chat", "get", userId, [messageId]), null)),
    post: async (acting, channelId, markdown, postOptions) =>
      io(async () => {
        record("chat", "post", actingAs(acting), [channelId, markdown, postOptions])
        return { messageId: crypto.randomUUID() }
      }),
    edit: async (acting, messageId, markdown) =>
      io(
        async () =>
          void record("chat", "edit", actingAs(acting, "message.edit"), [messageId, markdown]),
      ),
    recent: async (userId, channelId, limit, recentOptions) =>
      io(async () => (record("chat", "recent", userId, [channelId, limit, recentOptions]), null)),
  }

  const emitEvent = async (eventName: string, data: Readonly<Record<string, unknown>>) => {
    if (!(contributes.events?.emit ?? []).includes(eventName)) {
      throw new Error(`Event ${eventName} is not declared in contributes.events.emit`)
    }
    emitted.push({ type: `${id}:${eventName}`, data: JSON.parse(JSON.stringify(data)) as unknown })
  }

  const declaredLink = (linkId: string) => {
    if (!(contributes.links ?? []).some((link) => link.id === linkId)) {
      throw new Error(`Link provider ${linkId} is not declared in contributes.links`)
    }
    return linkId
  }

  const settingsScope = (scope: "workspace" | "user" | "project", ownerId: string) => {
    const all = async () =>
      io(async () => {
        const values: Record<string, SettingValue> = {}
        for (const field of contributes.settings?.[scope] ?? []) {
          const value = settingValues.get(`${settingsOwnerKey(scope, ownerId)}${field.key}`)
          if (value !== undefined) values[field.key] = value
          else if (field.default !== undefined) values[field.key] = field.default
        }
        return values
      })
    return {
      get: async (key: string) => (await all())[key] as never,
      all,
    }
  }

  /** The provider and its own key for an address, as the host matches it. */
  const matchLink = (address: string) => {
    let parsed: URL
    try {
      parsed = new URL(address)
    } catch {
      return null
    }
    for (const link of contributes.links ?? []) {
      const linkProvider = linkProviders.get(link.id)
      if (linkProvider === undefined) continue
      if (!link.patterns.some((pattern) => new URLPattern(pattern).test(parsed))) continue
      const local = linkProvider.parse(parsed)
      if (typeof local === "string" && /^[\x21-\x7e]{1,300}$/.test(local)) {
        return { linkId: link.id, local, key: `${id}:${link.id}:${local}` }
      }
    }
    return null
  }

  const registered = (): Registered => ({
    itemTypes: [...itemTypes.keys()],
    links: [...linkProviders.keys()],
    hooks: beforeHooks.map((hook) => hook.name),
    transformers: [...transformers.keys()],
    jobs: [...handlers.keys()],
    events: [...eventHandlers].flatMap(([type, list]) =>
      list.map((entry) => ({ type, durable: entry.durable })),
    ),
    services: [...provided.keys()],
    implementations: [...implemented.keys()],
    cli: [...cli.keys()],
    seed: seeds.length > 0,
    ranker: rankFn !== undefined,
    search: provider !== undefined,
    signIn: signIn !== undefined,
    hookPaths: hooks.map((hook) => hook.path),
  })

  const host: TestHost = {
    id,
    version: options.version ?? "2.1.0",
    url,
    sql,
    log: {
      info: (message, details) => logs.push({ level: "info", message, details }),
      warn: (message, details) => logs.push({ level: "warn", message, details }),
      error: (message, error) => logs.push({ level: "error", message, details: String(error) }),
    },
    db: {
      ...queries(sql),
      query: (text, params) => io(() => queries(sql).query(text, params)),
      transaction: (run) =>
        io(
          () =>
            (withDatabase
              ? sql.begin((tx) =>
                  insideTransaction("host.db.transaction", () =>
                    run(queries(tx as unknown as SQL)),
                  ),
                )
              : insideTransaction("host.db.transaction", () => run(queries(sql)))) as never,
        ),
    },
    transaction: <A>(run: (tx: ComponentTransaction) => Promise<A>) =>
      io(async () => {
        const body = (client: SQL) => {
          const pending: Array<{ type: string; data: unknown }> = []
          const tx: ComponentTransaction = {
            ...queries(client),
            items,
            references: setReferences,
            tasks,
            docs,
            chat,
            emit: async (eventName, data) => {
              if (!(contributes.events?.emit ?? []).includes(eventName)) {
                throw new Error(`Event ${eventName} is not declared in contributes.events.emit`)
              }
              pending.push({ type: `${id}:${eventName}`, data })
            },
          }
          return insideTransaction("host.transaction", () => run(tx)).then((value) => {
            emitted.push(...pending)
            return value
          })
        }
        return withDatabase
          ? (sql.begin((tx) => body(tx as unknown as SQL)) as Promise<A>)
          : body(sql)
      }),
    secrets: {
      get: async (key) => {
        refuse(secretNameProblem(key))
        return io(async () => secretValues.get(key) ?? null)
      },
      set: async (key, value) => {
        refuse(secretNameProblem(key))
        refuse(secretValueProblem(value))
        return io(async () => void secretValues.set(key, value))
      },
      delete: async (key) => {
        refuse(secretNameProblem(key))
        return io(async () => void secretValues.delete(key))
      },
      forUser: (userId) => {
        if (!isUserId(userId)) throw new Error("userId is not a member id")
        return {
          // Someone not (or no longer) among `people` is deactivated: nothing is handed out.
          get: async (key) => {
            refuse(secretNameProblem(key))
            return io(async () =>
              users.has(userId) ? (userSecretValues.get(`${userId}:${key}`) ?? null) : null,
            )
          },
          set: async (key, value) => {
            refuse(secretNameProblem(key))
            refuse(secretValueProblem(value))
            return io(async () => {
              if (!users.has(userId)) throw new Error("That person is not an active member")
              userSecretValues.set(`${userId}:${key}`, value)
            })
          },
          delete: async (key) => {
            refuse(secretNameProblem(key))
            return io(async () => void userSecretValues.delete(`${userId}:${key}`))
          },
        }
      },
    },
    userSecretValues,
    settings: {
      workspace: settingsScope("workspace", ""),
      user: (userId) => {
        if (!isUserId(userId)) throw new Error("userId is not a member id")
        return settingsScope("user", userId)
      },
      project: (projectId) => settingsScope("project", projectId),
      onChange: (handler) => void settingsHandlers.push(handler),
    },
    changeSettings: async (owner, values) => {
      const ownerId =
        owner.scope === "user" ? owner.userId : owner.scope === "project" ? owner.projectId : ""
      const fields = contributes.settings?.[owner.scope] ?? []
      for (const [key, value] of Object.entries(values)) {
        const field = fields.find((candidate) => candidate.key === key)
        if (field === undefined) throw new Error(`${key} is not a setting`)
        if (value === null) {
          if (field.required === true && field.default === undefined) {
            throw new Error(`${key} is required`)
          }
          continue
        }
        refuse(settingValueProblem(field, value))
      }
      for (const [key, value] of Object.entries(values)) {
        const stored = `${settingsOwnerKey(owner.scope, ownerId)}${key}`
        if (value === null) settingValues.delete(stored)
        else settingValues.set(stored, value)
      }
      const change: SettingsChange = {
        scope: owner.scope,
        ...(owner.scope === "user" ? { userId: owner.userId } : {}),
        ...(owner.scope === "project" ? { projectId: owner.projectId } : {}),
        keys: Object.keys(values),
      }
      for (const handler of settingsHandlers) await handler(change)
    },
    links: {
      provide: (linkId, linkProvider) => void linkProviders.set(declaredLink(linkId), linkProvider),
      invalidate: async (linkId, keys) =>
        io(async () => void invalidations.push({ link: declaredLink(linkId), viewer: null, keys })),
      invalidateViewer: async (userId, linkId, keys) =>
        io(
          async () =>
            void invalidations.push({
              link: declaredLink(linkId),
              viewer: userId,
              keys: keys ?? null,
            }),
        ),
    },
    invalidations,
    linkKey: (address) => matchLink(address)?.key ?? null,
    resolveLinks: async (userId, keys) => {
      const views: Record<string, LinkView> = {}
      const byLink = new Map<string, Array<string>>()
      for (const key of keys) {
        views[key] = { state: "hidden" }
        const [owner, linkId, ...rest] = key.split(":")
        if (owner !== id || linkId === undefined || !linkProviders.has(linkId)) continue
        byLink.set(linkId, [...(byLink.get(linkId) ?? []), rest.join(":")])
      }
      for (const [linkId, locals] of byLink) {
        const controller = new AbortController()
        const answers = await withTimeout(
          () => linkProviders.get(linkId)!.resolve(locals, userId, controller.signal),
          RESOLVE_MS,
        ).catch(() => {
          controller.abort()
          return {} as Readonly<Record<string, LinkResolution>>
        })
        for (const local of locals) {
          const one = answers[local]
          const key = `${id}:${linkId}:${local}`
          if (one?.state === "visible") {
            const card = normalizeCard(one.card, (address) => address)
            if (card !== null) {
              views[key] = {
                state: "visible",
                card: localizeCard(card, users.get(userId)?.locale ?? "en"),
              }
            }
          } else if (one?.state === "connect" && one.path.startsWith("/")) {
            views[key] = {
              state: "connect",
              label: linkText(one.label, 100) ?? "",
              path: `/x/${id}${one.path}`,
            }
          }
        }
      }
      return views
    },
    searchLinks: async (linkId, userId, query, limit = 10) => {
      const search = linkProviders.get(declaredLink(linkId))?.search
      if (search === undefined) return []
      const controller = new AbortController()
      const found = await withTimeout(
        () => search(userId, query, limit, controller.signal),
        SEARCH_MS,
      ).catch(() => {
        controller.abort()
        return []
      })
      return found.slice(0, limit).flatMap((item) => {
        const matched = matchLink(item.url)
        const card = normalizeCard(item.card, (address) => address)
        return matched === null || matched.linkId !== linkId || card === null
          ? []
          : [
              {
                url: item.url,
                key: matched.key,
                card: localizeCard(card, users.get(userId)?.locale ?? "en"),
              },
            ]
      })
    },
    people: {
      get: async (userId) =>
        io(async () => (isUserId(userId) ? (users.get(userId) ?? null) : null)),
      can: async (userId, _action, itemId) =>
        io(async () => (await items.readable(userId, [itemId])).length > 0),
      allowed: async (userId, _action, itemIds) => io(() => items.readable(userId, itemIds)),
      // Built-in roles' defaults only: a test that needs an assigned role adds the member as admin.
      holds: async (userId, permission) => {
        const declared = (contributes.permissions ?? []).find((item) => item.name === permission)
        if (declared === undefined && !isWorkspaceCapability(permission)) {
          throw new Error(
            `Permission ${permission} is neither declared in contributes.permissions nor one of core's`,
          )
        }
        return io(async () => {
          const user = users.get(userId)
          return (
            user !== undefined &&
            (declared === undefined
              ? hasCapability(user.role, permission as WorkspaceCapability)
              : declared.defaultRoles.includes(user.role))
          )
        })
      },
      /** No teams in memory: every team is unknown. */
      team: async (teamId) => io(async () => (record("people", "team", null, [teamId]), null)),
      teams: async (viewerId) => io(async () => (record("people", "teams", null, [viewerId]), [])),
      exports: (handler) => void exportHandlers.push(handler),
      search: async (viewerId, query, limit) => {
        refuse(userSearchProblem(query, limit))
        return io(async () => {
          const viewer = users.get(viewerId)
          if (viewer === undefined) return []
          const text = query.trim().toLowerCase()
          const starts = (user: ComponentUserMatch) =>
            user.name.toLowerCase().startsWith(text) ||
            (user.email?.toLowerCase().startsWith(text) ?? false)
          return [...users.values()]
            .map((user) => ({ ...user, email: emailVisible(viewer, user.id) ? user.email : null }))
            .filter((user) => userMatches(user, query))
            .toSorted(
              (a, b) => Number(starts(b)) - Number(starts(a)) || a.name.localeCompare(b.name),
            )
            .slice(0, limit)
        })
      },
      add: (user) => {
        users.set(user.id, user)
        mirror(`insert into public."user" (id) values ($1) on conflict do nothing`, [user.id])
      },
      remove: (userId) => {
        users.delete(userId)
        void recheckHolds()
      },
    },
    http: {
      route: (method, path, handler, routeOptions) =>
        void routes.push(compile(method, path, handler, routeOptions?.maxBodyBytes ?? ROUTE_BODY)),
      hook: (method, path, handler, routeOptions) =>
        void hooks.push(compile(method, path, handler, routeOptions?.maxBodyBytes ?? HOOK_BODY)),
      availability: (handler) => void (availabilityFn = handler),
    },
    jobs: {
      handle: (jobName, handler, handlerOptions) => {
        declaredJob(jobName)
        handlers.set(jobName, {
          run: handler,
          limitMs: Math.min(handlerOptions?.timeLimitMs ?? JOB_MS, MAX_JOB_MS),
        })
      },
      enqueue: async (jobName, data, jobOptions) => {
        declaredJob(jobName)
        return io(async () => {
          if (
            jobOptions?.singletonKey !== undefined &&
            jobQueue.some((job) => job.singletonKey === jobOptions.singletonKey)
          )
            return
          jobQueue.push({
            name: jobName,
            data: JSON.parse(JSON.stringify(data ?? null)),
            startAfter: jobOptions?.startAfter?.getTime() ?? 0,
            singletonKey: jobOptions?.singletonKey,
            attempts: 0,
          })
        })
      },
      schedule: async (jobName, cron) => {
        declaredJob(jobName)
        return io(async () => void scheduled.push({ name: jobName, cron }))
      },
    },
    events: {
      on: (
        typeOrRef: string | EventRef<object>,
        handler: (event: ComponentEvent<never>) => Promise<void>,
        eventOptions?: ComponentEventOptions,
      ) => {
        const type = typeof typeOrRef === "string" ? typeOrRef : typeOrRef.type
        const durable = eventOptions?.durable === true
        lateUndeclared(
          `Event handler for ${type}`,
          (contributes.events?.subscribe ?? []).some(
            (event) => event.type === type && (event.durable ?? false) === durable,
          ),
        )
        const list = eventHandlers.get(type) ?? []
        list.push({
          handler: handler as (event: ComponentEvent<never>) => Promise<void>,
          durable,
        })
        eventHandlers.set(type, list)
      },
      emit: (eventName, data) => io(() => emitEvent(eventName, data)),
    },
    emit: async (event) => {
      const delivered = { ...event, id: event.id ?? crypto.randomUUID() } as ComponentEvent<never>
      for (const { handler } of eventHandlers.get(event.type) ?? []) await handler(delivered)
    },
    notifications: {
      send: async (notification) => {
        refuse(notificationProblem(notification))
        if (
          notification.kind !== undefined &&
          !(contributes.notifications ?? []).some((kind) => kind.kind === notification.kind)
        ) {
          throw new Error(`${notification.kind} is not among contributes.notifications`)
        }
        if (notification.link !== undefined) declaredLink(notification.link.id)
        return io(async () => void notifications.push(notification))
      },
    },
    sentNotifications: notifications,
    realtime: {
      publish: async (audience, topic, data) => {
        if (audience.to === "user" && !isUserId(audience.userId)) {
          throw new Error("userId is not a member id")
        }
        refuse(topicProblem(topic))
        refuse(realtimeDataProblem(data))
        return io(
          async () =>
            void published.push({
              audience,
              userId: audience.to === "user" ? audience.userId : null,
              topic,
              data: data === undefined ? null : JSON.parse(JSON.stringify(data)),
            }),
        )
      },
    },
    search: {
      provide: (search) => {
        lateUndeclared("A search provider", contributes.search !== undefined)
        provider = search
      },
      rank: (ranker) => {
        lateUndeclared("A search ranker", contributes.ranker === true)
        rankFn = ranker
      },
    },
    trail: {
      record: async (entry) => {
        refuse(trailActionProblem(entry.action))
        return io(
          async () =>
            void trailEntries.push({
              action: entry.action,
              userId: actingAs(entry.as, "component.trail"),
              details: entry.details,
            }),
        )
      },
    },
    net: {
      resolvePublic: async (hostname) => {
        refuseInTransaction("host.net.resolvePublic")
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
      fetch: async (url, init) => {
        refuseInTransaction("host.net.fetch")
        requirePermission("network", "host.net.fetch")
        const answer = URL.canParse(url) ? remote.get(new URL(url).origin) : undefined
        if (answer === undefined) {
          throw Object.assign(new Error(`${url} does not resolve`), { code: "unresolved" })
        }
        return answer(new Request(url, init))
      },
    },
    services: {
      provide: (ref, impl) => {
        if (manifest.provides?.[ref.id] !== ref.version) {
          throw new Error(`Service ${ref.id} ${ref.version} is not declared in provides`)
        }
        provided.set(ref.id, impl)
      },
      require: (ref) => {
        if (manifest.requires?.[ref.id] === undefined) {
          throw new Error(`Service ${ref.id} is not declared in requires`)
        }
        return serviceProxy(ref.id)
      },
      optional: <T extends object>(ref: ServiceRef<T>) => {
        if (manifest.optional?.[ref.id] === undefined) {
          throw new Error(`Service ${ref.id} is not declared in optional`)
        }
        const proxy = serviceProxy<T>(ref.id)
        return {
          get current() {
            return external.has(ref.id) ? proxy : undefined
          },
        }
      },
      implement: (ref, impl) => {
        if (manifest.implements?.[ref.id] === undefined) {
          throw new Error(`Extension point ${ref.id} is not declared in implements`)
        }
        implemented.set(ref.id, impl)
      },
      implementations: <I extends object>(ref: ExtensionRef<I>) => {
        if (manifest.provides?.[ref.id] === undefined) {
          throw new Error(`Extension point ${ref.id} is not declared in provides`)
        }
        return [...(implementers.get(ref.id)?.keys() ?? [])].map((componentId) => ({
          componentId,
          service: serviceProxy<I>(ref.id, () => implementers.get(ref.id)?.get(componentId)),
        }))
      },
    },
    hooks: {
      before: (hookName, handler, hookOptions) => {
        lateUndeclared(`Hook ${hookName}`, (contributes.hooks ?? []).includes(hookName))
        beforeHooks.push({
          name: hookName,
          priority: hookOptions?.priority ?? 0,
          handler: handler as (input: never, context: never) => Promise<unknown>,
        })
      },
      transform: (transformerName, transformer) => {
        lateUndeclared(
          `Transformer ${transformerName}`,
          (contributes.transformers ?? []).includes(transformerName),
        )
        transformers.set(
          transformerName,
          transformer as (value: never, context: never) => Promise<unknown>,
        )
      },
    },
    items: {
      ...items,
      define: (type, impl) => {
        lateUndeclared(
          `Item type ${type}`,
          (contributes.itemTypes ?? []).some((declared) => declared.name === type),
        )
        itemTypes.set(type, impl)
      },
      // The ids `readable` keeps for the person now, written into the condition.
      readableSql: (userId: string, column: string) => {
        const ids = [...itemStore.values()].flatMap((item) =>
          !item.deleted && users.has(userId) && readsItem(userId, item) ? [item.id] : [],
        )
        return `(${column} = any('{${ids.join(",")}}'::uuid[]))`
      },
    },
    /** In memory: nothing is hidden from anyone, and what is written is stored as it is. */
    richText: {
      mask: async (userId, texts) =>
        io(async () => (record("richText", "mask", userId, []), texts)),
      store: async (acting, text) =>
        io(async () => (record("richText", "store", actingAs(acting), []), text)),
      resolveLinks: async (userId, markdown) =>
        io(async () => (record("richText", "resolveLinks", userId, []), markdown)),
    },
    references: {
      ...setReferences,
      from: async (userId, itemIds) =>
        io(
          async () => (record("references", "from", userId, [itemIds]), [] as Array<ItemReference>),
        ),
      to: async (userId, itemIds) =>
        io(async () => (record("references", "to", userId, [itemIds]), [] as Array<ItemReference>)),
      page: async (userId, query) =>
        io(
          async () => (
            record("references", "page", userId, [query]),
            { references: [], next: null }
          ),
        ),
    },
    tags: {
      of: async (userId, itemIds) => io(async () => (record("tags", "of", userId, [itemIds]), {})),
      items: async (userId, paths, limit) =>
        io(async () => (record("tags", "items", userId, [paths, limit]), [])),
    },
    tasks,
    docs,
    chat,
    projects: {
      get: async (userId, projectId) =>
        io(async () => (record("projects", "get", userId, [projectId]), null)),
      list: async (userId) =>
        io(async () => (record("projects", "list", userId, []), [] as Array<ProjectSummary>)),
      channel: async (userId, projectId) =>
        io(async () => (record("projects", "channel", userId, [projectId]), null)),
    },
    files: {
      get: async (userId, fileId) =>
        io(async () => (record("files", "get", userId, [fileId]), null)),
    },
    self,
    delegations: {
      grant: async (acting, purpose) =>
        io(async () => {
          const userId = actingAs(acting, "component.delegation.grant")
          if (userId === null || acting.kind !== "person") {
            throw new Error("Only a person, through a component, gives a delegation")
          }
          const delegationId = crypto.randomUUID()
          delegations.set(delegationId, { userId, purpose, createdAt: new Date(), revokedAt: null })
          record("delegations", "grant", userId, [purpose])
          return delegationId
        }),
      use: async (delegationId) =>
        io(async () => {
          const found = delegations.get(delegationId)
          if (found === undefined) throw new Error("No such delegation")
          if (found.revokedAt !== null) throw new Error("The delegation was revoked")
          if (!users.has(found.userId)) throw new Error("The person is no longer an active member")
          return person(found.userId, false, { delegationId })
        }),
      revoke: async (delegationId) => io(() => revokeDelegation(delegationId)),
      list: async () =>
        io(async () =>
          [...delegations].toReversed().map(([delegationId, found]) => ({
            id: delegationId,
            userId: found.userId,
            purpose: found.purpose,
            createdAt: found.createdAt,
            revokedAt: found.revokedAt,
          })),
        ),
      onRevoked: (handler) => void revokedHandlers.push(handler),
    },
    revokeDelegation,
    cli: {
      command: (commandName, handler) => {
        lateUndeclared(
          `Command ${commandName}`,
          (contributes.cli ?? []).some((declared) => declared.name === commandName),
        )
        cli.set(commandName, handler)
      },
    },
    auth: {
      provider: (definition) => {
        if (contributes.signIn !== true || manifest.phase !== "boot") {
          throw new Error(
            'A sign-in provider is a boot component declaring it: "phase": "boot" and contributes.signIn',
          )
        }
        if (signIn !== undefined) throw new Error("A component has one sign-in provider")
        signIn = definition
      },
      fetch: async (address, init) => {
        refuseInTransaction("host.auth.fetch")
        const response = await fetch(address, {
          method: init?.method ?? "GET",
          headers: init?.headers ?? {},
          ...(init?.body === undefined ? {} : { body: init.body }),
          redirect: "manual",
        })
        // The test host checks no address: nothing counts as private, and `publicOnly` is moot.
        return {
          status: response.status,
          headers: response.headers,
          body: await response.text(),
          private: false,
        }
      },
    },
    signInProvider: () => signIn,
    seed: (handler) => {
      lateUndeclared("Demo data", contributes.seed === true)
      seeds.push(handler)
    },
    secretValues,
    logs,
    published,
    trailEntries,
    emitted,
    calls,
    itemStore,
    dns,
    remote,
    resolved,
    jobQueue,
    scheduled,
    personFor: (userId) => person(userId),
    crossedPersonFor: (userId, crossing) =>
      person(userId, crossing?.assistant === true, {}, crossing?.assistant === true),
    call: async (user, method, path, init = {}) => {
      if ((await host.people.get(user.id)) === null) return new Response(null, { status: 403 })
      const found = dispatch(routes, method, path)
      if (found === null) return new Response("no route", { status: 404 })
      const req = request(`/api/components/${id}${path}`, method, found.route.maxBodyBytes, init)
      if (req === null) return new Response(null, { status: 413 })
      // As on the server: the person's handle ends with the response, or with their access to
      // the items the route named.
      const access = new AbortController()
      const hold = { userId: user.id, itemIds: new Set<string>(), access }
      holds.add(hold)
      access.signal.addEventListener("abort", () => holds.delete(hold), { once: true })
      const response = await answer(() =>
        found.route.handler({
          request: req,
          params: found.params,
          query: found.query,
          user,
          person: person(user.id, false, { signal: access.signal }),
          signal: access.signal,
          endWhenUnreadable: (itemIds) => {
            for (const itemId of itemIds) hold.itemIds.add(itemId)
            void recheckHolds()
          },
        }),
      )
      return endingWith(response, access)
    },
    callHook: async (method, path, init) => {
      const found = dispatch(hooks, method, path)
      if (found === null) return new Response("no route", { status: 404 })
      const req =
        init === undefined
          ? request(`/hooks/${id}${path}`, method, found.route.maxBodyBytes, {})!
          : new Request(`${url}/hooks/${id}${path}`, { method, ...init })
      return answer(() =>
        found.route.handler({ request: req, params: found.params, query: found.query }),
      )
    },
    availability: async (userId) => {
      const tell = availabilityFn
      if (tell === undefined) return null
      return JSON.parse(JSON.stringify((await withTimeout(() => tell(userId), SEARCH_MS)) ?? null))
    },
    searchProvider: () => {
      const search = provider
      if (search === undefined) throw new Error("No search provider")
      return async (input) =>
        (await withTimeout(() => search(input), SEARCH_MS)).slice(0, input.limit)
    },
    ranker: () => {
      const rank = rankFn
      if (rank === undefined) throw new Error("No ranker")
      return async (input) =>
        (await withTimeout(() => rank(input), SEARCH_MS)).slice(0, input.limit)
    },
    runJobs: async (runOptions = {}) => {
      const errors: Array<unknown> = []
      const due = jobQueue.filter(
        (job) => runOptions.ignoreDelay === true || job.startAfter <= Date.now(),
      )
      for (const job of due) jobQueue.splice(jobQueue.indexOf(job), 1)
      const run = async (job: TestJob) => {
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
      if (runOptions.concurrent === true) await Promise.all(due.map(run))
      else for (const job of due) await run(job)
      return errors
    },
    abortJobs: () => {
      for (const controller of runningJobs) controller.abort(new Error("The component stopped"))
    },
    runHook: async (hookName, input, userId = null) => {
      const fields = HOOK_FIELDS[hookName] ?? []
      let current: Record<string, unknown> = { ...input }
      const ordered = beforeHooks
        .filter((hook) => hook.name === hookName)
        .toSorted((a, b) => a.priority - b.priority)
      for (const hook of ordered) {
        const controller = new AbortController()
        let result: unknown
        try {
          result = await withTimeout(
            () =>
              (hook.handler as (input: unknown, context: unknown) => Promise<unknown>)(
                { ...current },
                { userId, signal: controller.signal },
              ),
            BEFORE_HOOK_MS,
          )
        } catch (error) {
          controller.abort(error)
          if (hookFailurePolicy(hookName) === "refuse") throw error
          continue
        }
        if (typeof result === "object" && result !== null && "reject" in result) {
          throw new Error(String(result.reject))
        }
        if (typeof result !== "object" || result === null) continue
        for (const field of fields) {
          if (field in result)
            current = { ...current, [field]: (result as Record<string, unknown>)[field] }
        }
      }
      return Object.fromEntries(fields.map((field) => [field, current[field]])) as never
    },
    runTransformer: async (transformerName, value) => {
      const transformer = transformers.get(transformerName)
      if (transformer === undefined) return value
      return (await (transformer as (value: unknown, context: unknown) => Promise<unknown>)(value, {
        userId: null,
        signal: new AbortController().signal,
      })) as typeof value
    },
    itemRoutes: async (type, ids) => {
      const impl = itemTypes.get(type)
      if (impl === undefined) throw new Error(`No item type ${type}`)
      return (await impl.routes(ids)).map((route) => ({ id: route.id, href: route.href }))
    },
    provideService: (ref, impl) => void external.set(ref.id, impl),
    withdrawService: (service) => void external.delete(service),
    provideImplementation: (ref, componentId, impl) => {
      const list = implementers.get(ref.id) ?? new Map<string, object>()
      list.set(componentId, impl)
      implementers.set(ref.id, list)
    },
    withdrawImplementation: (service, componentId) =>
      void implementers.get(service)?.delete(componentId),
    implementation: <I extends object>(ref: ExtensionRef<I>) => {
      const impl = implemented.get(ref.id)
      if (impl === undefined) throw new Error(`It does not implement ${ref.id}`)
      return impl as I
    },
    runCommand: async (commandName, args = []) => {
      const command = cli.get(commandName)
      if (command === undefined) throw new Error(`No command ${commandName}`)
      const lines: Array<string> = []
      await command(args, { print: (line) => lines.push(line) })
      return lines
    },
    runSeeds: async (ownerId) => {
      if (!users.has(ownerId)) throw new Error(`${ownerId} is not a member: add the owner first`)
      for (const seed of seeds) await seed(person(ownerId))
    },
    personalExport: async (userId) => {
      const sections: Record<string, unknown> = {}
      for (const handler of exportHandlers) {
        Object.assign(sections, JSON.parse(JSON.stringify(await handler(userId))) as object)
      }
      return sections
    },
    start: async (server) => {
      phase = "register"
      try {
        const result = server.register?.(host) as unknown
        if (result instanceof Promise)
          throw new Error("register must not be async; start work in activate")
      } finally {
        phase = "active"
      }
      const stop = (await server.activate?.(host)) ?? (async () => {})
      const problems = contributionProblems(manifest, registered())
      if (problems.length > 0) {
        await stop()
        throw new Error(`Its code does not match its manifest: it ${problems.join("; it ")}`)
      }
      phase = "running"
      return stop
    },
    registered,
    close: async () => {
      if (admin === null) return
      // People added just before are still being written.
      await Promise.allSettled([mirrored])
      await sql.close()
      await admin.unsafe(`drop database if exists ${name} with (force)`)
      await admin.close()
    },
  }
  return host
}

/**
 * Every difference between what `manifest` declares and what `server` registers in `register`
 * and `activate`, run on a host without a database (queries answer no rows); none when they
 * match. Fit for a unit test of every component.
 */
export const checkContributions = async (
  manifest: ComponentManifest,
  server: ComponentServer,
): Promise<ReadonlyArray<string>> => {
  const host = await createTestHost({ manifest, database: false })
  host.people.add(member("checker"))
  server.register?.(host)
  const stop = (await server.activate?.(host)) ?? (async () => {})
  try {
    return contributionProblems(manifest, host.registered())
  } finally {
    await stop()
  }
}

/** A member with a real member id (a UUID), named `name`. */
export const member = (name: string, role: ComponentUser["role"] = "member"): ComponentUser => ({
  id: crypto.randomUUID(),
  name,
  email: `${name}@example.test`,
  role,
  locale: "en",
})

/** The manifest at `dir/audit-component.json`, typed for the test host. */
export const readManifest = async (dir: string): Promise<ComponentManifest> =>
  (await Bun.file(join(dir, "audit-component.json")).json()) as ComponentManifest
