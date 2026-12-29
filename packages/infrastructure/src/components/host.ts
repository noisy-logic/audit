/**
 * The `ServerHost` one running component gets: the promise API of `@audit/component-sdk/server`
 * over the application's use cases. Every call into the app runs as an actor the host resolves
 * from a handle it made (`request.person`, a delegation, `host.self`), never from an id the
 * component passes. Registration calls record handlers on the component's entry; I/O is refused
 * while it is still registering.
 */
import {
  componentJob,
  componentScheduleKey,
  findMember,
  memberAllowed,
  memberCan,
  memberHolds,
  publishComponentRealtime,
  readSecret,
  recordComponentTrail,
  removeSecret,
  searchMembers,
  teamsSeenBy,
  sendComponentNotification,
  writeSecret,
} from "@audit/application/components/host"
import { DurableOutbox } from "@audit/application/components/hooks"
import {
  createItem,
  grantItem,
  recordItem,
  removeItem,
  revokeItem,
  setItemReferences,
  updateItem,
} from "@audit/application/components/items"
import { ComponentData } from "@audit/application/components/ports"
import {
  commentOnTask,
  componentActor,
  commentOnDocFor,
  createDocFor,
  createTaskFor,
  docContentFor,
  dueTasksFor,
  editDocFor,
  editMessageFor,
  editParagraphFor,
  fileFor,
  findTaskByRef,
  boardColumnsFor,
  getDocFor,
  getMessageFor,
  getProjectFor,
  getTask,
  grantDelegation,
  itemDescriptions,
  itemDetailsOf,
  itemFor,
  itemList,
  itemReferencePage,
  itemReferences,
  itemScan,
  itemTexts,
  itemTextsFor,
  itemTags,
  linkedMarkdownFor,
  linkMentionFor,
  linkTaskFor,
  listProjectsFor,
  maskedTexts,
  moveTaskFor,
  paragraphFor,
  postMessageFor,
  projectChannelFor,
  readableItems,
  taggedItems,
  visibleItemTypes,
  recentMessagesFor,
  renameDocFor,
  revokeDelegation,
  unlinkedMentionsFor,
  componentDelegations,
  sharedWithReadersOf,
  storedText,
  tasksFor,
  teamFor,
  titledItemsOf,
  updateTaskFor,
  useDelegation,
} from "@audit/application/components/services"
import type { ApplicationServices } from "@audit/application/services"
import { indexingTransaction, indexItems } from "@audit/application/search/reindex"
import { EventBus } from "@audit/application/shared/event-bus"
import { Jobs } from "@audit/application/shared/jobs"
import { Transactions } from "@audit/application/shared/transactions"
import { CommandScope } from "@audit/application/trail"
import type { ProviderHttpShape } from "@audit/application/auth/provider-http"
import type {
  Acting,
  AuthFetchError,
  AuthProviderDefinition,
  ComponentChangeReason,
  ComponentDatabase,
  ComponentEvent,
  ComponentEventOptions,
  ComponentFetchInit,
  EventRef,
  ComponentQueries,
  ComponentSearchHit,
  ComponentTransaction,
  ItemTypeImpl,
  LinkProvider,
  Person,
  RankedItem,
  ServerHost,
  ExtensionRef,
  ServiceRef,
  SettingsChange,
  SettingsScope,
  SettingValue,
  TaskChangeOptions,
} from "@audit/component-sdk/server"
import { invalidateComponentLinks } from "@audit/application/components/links"
import { componentSettingsValues } from "@audit/application/components/settings"
import type { SettingsOwner } from "@audit/application/components/ports"
import { ProjectId, UserId } from "@audit/domain/ids"
import { CurrentActor } from "@audit/domain/actor"
import type { BeforeHookName, TransformerName } from "@audit/domain/components/hooks"
import { jobNameProblem } from "@audit/domain/components/host-rules"
import { type ChangeReason, externalKey, isLocalLinkKey } from "@audit/domain/components/links"
import {
  type ComponentId,
  type ComponentManifest,
  type ComponentPermission,
  componentSchemaName,
  storedNotificationKind,
} from "@audit/domain/components/manifest"
import { parseRange, parseVersion, satisfies } from "@audit/domain/components/semver"
import type { DomainEvent } from "@audit/domain/events"
import type { EntityId } from "@audit/domain/ids"
import { isWorkspaceCapability, type Permission } from "@audit/domain/permissions"
import { type Context, Effect, Option, Schema, type Semaphore } from "effect"
import { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { readableCondition } from "../persistence/component-data.ts"
import { codeFailed, type ComponentLimits, messageOf, TimedOut, withTimeout } from "./limits.ts"
import type { Route, RouteCompiler } from "./routes.ts"

export interface JobHandler {
  readonly run: (data: unknown, context: { readonly signal: AbortSignal }) => Promise<void>
  /** Its time limit. */
  readonly ms: number
}

export interface BeforeHookEntry {
  readonly name: BeforeHookName
  readonly priority: number
  readonly handler: (input: never, context: never) => Promise<unknown>
}

export type EventHandler = (event: ComponentEvent<never>) => Promise<void>

/** What a component registered, kept until it stops. */
export interface Registrations {
  readonly routes: Array<Route>
  readonly hooks: Array<Route>
  readonly jobs: Map<string, JobHandler>
  readonly events: Map<string, Array<{ readonly handler: EventHandler; readonly durable: boolean }>>
  readonly beforeHooks: Array<BeforeHookEntry>
  readonly transformers: Map<TransformerName, (value: never, context: never) => Promise<unknown>>
  readonly services: Map<string, object>
  /** Its implementations of other components' extension points, by their id. */
  readonly implementations: Map<string, object>
  readonly itemTypes: Map<string, ItemTypeImpl>
  readonly cli: Map<
    string,
    (args: ReadonlyArray<string>, io: { readonly print: (line: string) => void }) => Promise<void>
  >
  readonly seeds: Array<(owner: Person) => Promise<void>>
  /** Its sign-in provider (`host.auth.provider`). */
  signIn: AuthProviderDefinition | undefined
  /** Its sections of a person's export (`host.people.exports`). */
  readonly exports: Array<(userId: string) => Promise<Readonly<Record<string, unknown>>>>
  /** Link providers by their declared id. */
  readonly links: Map<string, LinkProvider>
  readonly settingsHandlers: Array<(change: SettingsChange) => void | Promise<void>>
  readonly revokedHandlers: Array<
    (revoked: { readonly delegationId: string; readonly userId: string }) => void | Promise<void>
  >
  search:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<ComponentSearchHit>>)
    | undefined
  ranker:
    | ((input: {
        userId: string
        text: string
        limit: number
      }) => Promise<ReadonlyArray<RankedItem>>)
    | undefined
  /** What the interface learns of it for a person at start (`host.http.availability`). */
  availability: ((userId: string) => Promise<unknown>) | undefined
}

export const emptyRegistrations = (): Registrations => ({
  routes: [],
  hooks: [],
  jobs: new Map(),
  events: new Map(),
  beforeHooks: [],
  transformers: new Map(),
  services: new Map(),
  implementations: new Map(),
  itemTypes: new Map(),
  cli: new Map(),
  seeds: [],
  signIn: undefined,
  exports: [],
  links: new Map(),
  settingsHandlers: [],
  revokedHandlers: [],
  search: undefined,
  ranker: undefined,
  availability: undefined,
})

export interface HostEntry extends Registrations {
  readonly id: ComponentId
  readonly version: string
  readonly manifest: ComponentManifest
  /**
   * `register`: only registrations; `active`: everything, while `activate` runs; `running`: its
   * registrations matched the manifest, and a later one must be declared there too.
   */
  phase: "register" | "active" | "running"
  /** Set when it stops or fails to start: every host call from then on is refused. */
  closed: boolean
}

/** What a service call rejects with once its provider stopped. */
export class ServiceUnavailable extends Error {
  readonly code = "service_unavailable"
  constructor(readonly service: string) {
    super(`The service ${service} is not available: its provider is not running`)
  }
}

/**
 * Where a person's handle came from, which it never outlives: a request (its `signal` fires when
 * the response ends or the person's access does) or a delegation (checked again on every use).
 */
export interface PersonOrigin {
  readonly signal?: AbortSignal
  readonly delegationId?: string
}

interface Handle extends PersonOrigin {
  readonly componentId: ComponentId
  readonly userId: string | null
  readonly assistant: boolean
  /**
   * The component whose handle this one was made from, when a person's handle crossed into a
   * service call: an assistant handle then needs the `assistant` permission there, not here.
   */
  readonly from?: ComponentId
}

/** Every handle the host gave out: a component can act only through one of its own. */
const handles = new WeakMap<object, Handle>()

const makeSelf = (componentId: ComponentId): Acting => {
  const self = Object.freeze({ kind: "component" as const, userId: null })
  handles.set(self, { componentId, userId: null, assistant: false })
  return self
}

export const makePerson = (
  componentId: ComponentId,
  userId: string,
  assistant: boolean,
  origin: PersonOrigin,
  from?: ComponentId,
): Person => {
  const person: Person = Object.freeze({
    kind: assistant ? ("assistant" as const) : ("person" as const),
    userId,
    // Only an assistant handle that crossed keeps where its permission came from; a person's
    // handle turned into the assistant here needs this component's own permission.
    assistant: () => makePerson(componentId, userId, true, origin, assistant ? from : undefined),
  })
  handles.set(person, {
    componentId,
    userId,
    assistant,
    ...origin,
    ...(from === undefined ? {} : { from }),
  })
  return person
}

/**
 * A service call's arguments as the called component gets them: a person's handle the caller
 * passes becomes the called component's handle for the same person, from the same request or
 * delegation, so the callee acts as that person through its own host and is checked there. Other
 * values pass unchanged; a handle of another component or `host.self` stays foreign and is refused
 * where it is used.
 */
const crossHandles = (
  caller: { readonly id: ComponentId; readonly permissions: ReadonlyArray<string> },
  callee: ComponentId,
  args: ReadonlyArray<unknown>,
): ReadonlyArray<unknown> =>
  args.map((arg) => {
    const handle = typeof arg === "object" && arg !== null ? handles.get(arg) : undefined
    if (handle === undefined || handle.componentId !== caller.id || handle.userId === null) {
      return arg
    }
    if (
      handle.assistant &&
      handle.from === undefined &&
      !caller.permissions.includes("assistant")
    ) {
      throw new Error("Acting as the assistant needs the assistant permission")
    }
    const origin: PersonOrigin = {
      ...(handle.signal === undefined ? {} : { signal: handle.signal }),
      ...(handle.delegationId === undefined ? {} : { delegationId: handle.delegationId }),
    }
    return makePerson(
      callee,
      handle.userId,
      handle.assistant,
      origin,
      handle.assistant ? (handle.from ?? caller.id) : undefined,
    )
  })

export interface HostContext {
  readonly limits: ComponentLimits
  readonly url: string
  readonly runEffect: <A, E>(
    effect: Effect.Effect<A, E, ApplicationServices | SqlClient.SqlClient>,
  ) => Promise<A>
  readonly log: (
    id: string,
    level: "info" | "warn" | "error",
    message: string,
    details?: unknown,
  ) => void
  readonly compile: RouteCompiler
  /** The running provider of a service, if any. */
  readonly provider: (service: string) => HostEntry | undefined
  /** The running components that implement an extension point. */
  readonly implementers: (service: string) => ReadonlyArray<HostEntry>
  readonly resolvePublic: (hostname: string) => Promise<ReadonlyArray<string>>
  /** The pinned client for sign-in providers' configured URLs (`host.auth.fetch`). */
  readonly providerHttp: ProviderHttpShape
  /** Shared by every component: `limits.transactions` connections held by their code at once. */
  readonly connections: Semaphore.Semaphore
  /** `fetch` under the address policy for one component (`host.net.fetch`). */
  readonly fetch: (
    componentId: string,
  ) => (url: string, init?: ComponentFetchInit) => Promise<Response>
}

/** Runs a use case for the component, inside whatever transaction is current. */
type Exec = <A, E>(
  effect: Effect.Effect<A, E, ApplicationServices | SqlClient.SqlClient>,
) => Promise<A>

const refuse = (problem: string | null) => {
  if (problem !== null) throw new Error(problem)
}

export const buildHost = (context: HostContext, entry: HostEntry): ServerHost => {
  const { limits, runEffect } = context
  const id = entry.id
  const manifest = entry.manifest
  const contributes = manifest.contributes ?? {}
  const searchPath = `"${componentSchemaName(id)}", public`
  const timeout = `${limits.statementMs}ms`
  const self = makeSelf(id)
  const netFetch = context.fetch(id)

  const stopped = () => new Error(`${id} has stopped; its host no longer answers`)
  const registering = () => new Error(`${id} called the host during register; do that in activate`)
  /** A use case for the component, refused once it stopped or while it registers. */
  const run = <A, E>(effect: Effect.Effect<A, E, ApplicationServices | SqlClient.SqlClient>) =>
    entry.closed
      ? Promise.reject(stopped())
      : entry.phase === "register"
        ? Promise.reject(registering())
        : runEffect(effect)
  /**
   * Adds a registration. Once `activate` is done its registrations were checked against the
   * manifest, so a later one the manifest does not declare (`declaredInManifest`) is refused: the
   * owner accepted the manifest, not what the code adds afterwards.
   */
  const register = (what: string, add: () => void, declaredInManifest = true) => {
    if (entry.closed) throw new Error(`${what} after the component stopped`)
    if (entry.phase === "running" && !declaredInManifest) {
      throw new Error(`${what} after activate is not declared in its manifest`)
    }
    add()
  }
  /** Refuses a call its manifest did not ask for: what the owner agreed to at install. */
  const declared = (permission: ComponentPermission, what: string) => {
    if (!manifest.permissions.includes(permission)) {
      throw new Error(`${what} needs the ${permission} permission in the manifest`)
    }
  }

  /** The actor behind a handle, which must be one the host gave this component. */
  const actorOf = (acting: Acting) =>
    Effect.suspend(() => {
      const handle = typeof acting === "object" && acting !== null ? handles.get(acting) : undefined
      if (handle === undefined || handle.componentId !== id) {
        return Effect.die(new Error("Act through request.person, a delegation or host.self"))
      }
      if (
        handle.assistant &&
        handle.from === undefined &&
        !manifest.permissions.includes("assistant")
      ) {
        return Effect.die(new Error("Acting as the assistant needs the assistant permission"))
      }
      if (handle.signal?.aborted === true) {
        return Effect.die(
          new Error(
            "This person's handle ended with the request it came from (the response ended, or their session or access did)",
          ),
        )
      }
      // A revoked delegation, a deactivated person or one no longer meeting the two-factor
      // policy ends the handle it gave.
      return handle.delegationId === undefined
        ? componentActor(id, handle.userId, handle.assistant)
        : Effect.andThen(
            useDelegation(id, handle.delegationId),
            componentActor(id, handle.userId, handle.assistant),
          )
    })
  const as = <A, E, R>(acting: Acting, effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(actorOf(acting), (actor) =>
      effect.pipe(Effect.provideService(CurrentActor, actor)),
    )
  /** A read for a person, as the component acting for them. */
  const viewing = <A, E, R>(userId: string, effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(componentActor(id, userId, false), (actor) =>
      effect.pipe(Effect.provideService(CurrentActor, actor)),
    )

  /**
   * Unprepared: an update's migrations change the component's tables while the server runs, and
   * a statement prepared before (`select * from rooms`) would then fail on every pooled
   * connection with "cached plan must not change result type".
   */
  const query =
    (sql: SqlClient.SqlClient) =>
    <Row extends object>(text: string, params?: ReadonlyArray<unknown>) =>
      sql
        .unsafe<Row>(text, (params ?? []) as Array<never>)
        .unprepared.pipe(Effect.map((rows) => rows as ReadonlyArray<Row>))

  /**
   * Work in a transaction with the component's schema first on the search path. It holds a
   * connection all along, so it waits for one of the permits all components share: however many
   * statements or transactions they start, and however long their code awaits inside one, the
   * rest of the server keeps connections of its own.
   */
  const scoped = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          // Local to the transaction: none of it outlives it on a pooled connection.
          yield* sql`
            select set_config('search_path', ${searchPath}, true),
              set_config('statement_timeout', ${timeout}, true),
              set_config('idle_in_transaction_session_timeout', ${timeout}, true)`
          return yield* work
        }),
      )
    }).pipe(context.connections.withPermit)

  /** The component's code inside a transaction, cut off (and rolled back) at its time limit. */
  const transactionBody = <A>(body: () => Promise<A>) =>
    Effect.tryPromise({
      try: () => withTimeout(body, limits.transactionMs, "The transaction"),
      catch: codeFailed,
    })

  /** Queries on the transaction's connection, from the component's promise code. */
  const queriesIn = (inner: Context.Context<SqlClient.SqlClient>): ComponentQueries => ({
    query: <Row extends object>(text: string, params?: ReadonlyArray<unknown>) =>
      Effect.runPromiseWith(inner)(
        Effect.flatMap(SqlClient.SqlClient, (sql) => query(sql)<Row>(text, params)),
      ).catch((error: unknown) => {
        throw error instanceof Error ? error : new Error(messageOf(error))
      }),
  })

  const db: ComponentDatabase = {
    query: (text, params) =>
      run(scoped(Effect.flatMap(SqlClient.SqlClient, (sql) => query(sql)(text, params)))),
    transaction: (body) =>
      run(
        scoped(
          Effect.gen(function* () {
            const inner = yield* Effect.context<SqlClient.SqlClient>()
            return yield* transactionBody(() => body(queriesIn(inner)))
          }),
        ),
      ),
  }

  const declaredLink = (linkId: string) => {
    if (!(contributes.links ?? []).some((link) => link.id === linkId)) {
      throw new Error(`Link provider ${linkId} is not declared in contributes.links`)
    }
    return linkId
  }

  /** One settings form as the component reads it: defaults, stored values and secrets. */
  const settingsScope = (owner: SettingsOwner): SettingsScope => ({
    get: (key) => run(componentSettingsValues(id, owner)).then((values) => values[key] as never),
    all: () =>
      run(componentSettingsValues(id, owner)) as Promise<Readonly<Record<string, SettingValue>>>,
  })

  const declaredJob = (name: string) => {
    refuse(jobNameProblem(name))
    if (!(contributes.jobs ?? []).some((job) => job.name === name)) {
      throw new Error(`Job ${name} is not declared in contributes.jobs`)
    }
    return name
  }

  /** Publishes a component event: queued for durable subscribers in `tx`, then to everyone. */
  const emitted = (name: string, data: Readonly<Record<string, unknown>>): DomainEvent => {
    if (!(contributes.events?.emit ?? []).includes(name)) {
      throw new Error(`Event ${name} is not declared in contributes.events.emit`)
    }
    return {
      _tag: "ComponentEmitted",
      componentId: id,
      name,
      data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
      entityId: null,
      projectId: null,
      actorId: null,
      version: null,
    }
  }

  // --- Core services, each on whatever transaction is current ---------------------------------

  /**
   * Search indexes the component's own items again, each from its type's `index` answer. Inside
   * `host.transaction` it joins it, so what it announces waits for the commit; outside, each item
   * is a transaction of its own.
   */
  const reindexing = (itemIds: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const data = yield* ComponentData
      const outer = yield* Effect.serviceOption(CommandScope)
      for (const itemId of itemIds) {
        const item = yield* data.findItem(itemId as EntityId, { lock: false })
        if (item === undefined || item.componentId !== id) continue
        const indexing = indexItems(item.type as never, [item.id])
        yield* (
          Option.isSome(outer)
            ? indexing.pipe(Effect.provideService(CommandScope, outer.value))
            : indexingTransaction("component.reindex", indexing)
        ).pipe(Effect.provideService(CurrentActor, { _tag: "system", reason: `component:${id}` }))
      }
    })

  /** `touched` collects the items created or changed, to index once their rows are committed. */
  const itemsService = (exec: Exec, touched?: Set<string>) => ({
    create: async (acting: Acting, input: Parameters<ServerHost["items"]["create"]>[1]) => {
      const itemId = (await exec(
        as(
          acting,
          createItem.execute({
            type: input.type,
            title: input.title,
            parentId: input.parentId as EntityId | null,
            restricted: input.restricted ?? false,
            ...(input.creatorOf === undefined ? {} : { creatorOf: input.creatorOf as EntityId }),
          }),
        ),
      )) as string
      touched?.add(itemId)
      return itemId
    },
    update: async (
      acting: Acting,
      itemId: string,
      patch: { title?: string; restricted?: boolean },
      options?: { readonly version?: number },
    ) => {
      const version = await exec(
        as(
          acting,
          updateItem.execute({
            itemId: itemId as EntityId,
            ...(patch.title === undefined ? {} : { title: patch.title }),
            ...(patch.restricted === undefined ? {} : { restricted: patch.restricted }),
            ...(options?.version === undefined ? {} : { version: options.version }),
          }),
        ),
      )
      touched?.add(itemId)
      return version
    },
    remove: (acting: Acting, itemId: string) =>
      exec(as(acting, removeItem.execute({ itemId: itemId as EntityId }))),
    grant: (
      acting: Acting,
      itemId: string,
      to: { readonly userId: string } | { readonly teamId: string },
      role: "viewer" | "commenter" | "editor" | "manager",
    ) => exec(as(acting, grantItem.execute({ itemId: itemId as EntityId, to: to as never, role }))),
    revoke: (
      acting: Acting,
      itemId: string,
      from: { readonly userId: string } | { readonly teamId: string },
    ) => exec(as(acting, revokeItem.execute({ itemId: itemId as EntityId, from: from as never }))),
    get: (userId: string, itemId: string) => exec(itemFor(userId, itemId)),
    types: () => exec(visibleItemTypes),
    list: (userId: string, query: Parameters<ServerHost["items"]["list"]>[1]) =>
      exec(itemList(userId, query)),
    describe: (userId: string, itemIds: ReadonlyArray<string>) =>
      exec(itemDescriptions(userId, itemIds)),
    readable: (userId: string, itemIds: ReadonlyArray<string>) =>
      exec(readableItems(userId, itemIds)),
    text: async (itemIds: ReadonlyArray<string>) => {
      declared("content.read_all", "host.items.text")
      return exec(itemTexts(itemIds))
    },
    textFor: async (userId: string, itemIds: ReadonlyArray<string>) => {
      declared("content.read_all", "host.items.textFor")
      return exec(itemTextsFor(userId, itemIds))
    },
    scan: async (page: { readonly after: string | null; readonly limit: number }) => {
      declared("content.read_all", "host.items.scan")
      return exec(itemScan(page))
    },
    record: (
      acting: Acting,
      itemId: string,
      action: string,
      details: Readonly<Record<string, unknown>> = {},
    ) =>
      exec(
        as(
          acting,
          recordItem.execute({ itemId: itemId as EntityId, action, details: { ...details } }),
        ),
      ),
    reindex: (itemIds: ReadonlyArray<string>) => exec(reindexing(itemIds)),
    details: (itemIds: ReadonlyArray<string>) => exec(itemDetailsOf(id, itemIds)),
    sharedWithReadersOf: async (itemId: string, itemIds: ReadonlyArray<string>) => {
      declared("content.read_all", "host.items.sharedWithReadersOf")
      return exec(sharedWithReadersOf(itemId, itemIds))
    },
  })

  const setReferences = (exec: Exec) => ({
    set: (
      acting: Acting,
      itemId: string,
      kind: "scheduled_for",
      targetIds: ReadonlyArray<string>,
    ) =>
      exec(
        as(
          acting,
          setItemReferences.execute({
            itemId: itemId as EntityId,
            kind,
            targetIds: targetIds as ReadonlyArray<EntityId>,
          }),
        ),
      ),
  })

  /** A reason as the history keeps it: its text, and the full key of the thing it names. */
  const storedReason = (reason: ComponentChangeReason | undefined): ChangeReason | undefined => {
    if (reason === undefined) return undefined
    if (reason.link === undefined) return { text: reason.text }
    if (!isLocalLinkKey(reason.link.key)) {
      throw new Error("A link key is 1 to 300 printable characters")
    }
    return {
      text: reason.text,
      link: externalKey(id, declaredLink(reason.link.id), reason.link.key),
    }
  }

  const tasksService = (exec: Exec) => ({
    get: (userId: string, taskId: string) => exec(viewing(userId, getTask(taskId))),
    due: (
      userId: string,
      window: { readonly from: Date; readonly to: Date; readonly projectId?: string },
    ) => exec(viewing(userId, dueTasksFor(window))),
    findByRef: (userId: string, ref: string) => exec(viewing(userId, findTaskByRef(ref))),
    list: (userId: string, query: Parameters<ServerHost["tasks"]["list"]>[1]) =>
      exec(viewing(userId, tasksFor(query))),
    columns: (userId: string, boardId: string) => exec(viewing(userId, boardColumnsFor(boardId))),
    create: (acting: Acting, input: Parameters<ServerHost["tasks"]["create"]>[1]) =>
      exec(as(acting, createTaskFor(input))),
    update: (
      acting: Acting,
      taskId: string,
      patch: Parameters<ServerHost["tasks"]["update"]>[2],
      options?: TaskChangeOptions,
    ) => exec(as(acting, updateTaskFor(taskId, patch, storedReason(options?.reason)))),
    move: (acting: Acting, taskId: string, columnId: string, options?: TaskChangeOptions) =>
      exec(as(acting, moveTaskFor(taskId, columnId, storedReason(options?.reason)))),
    comment: (acting: Acting, taskId: string, markdown: string) =>
      exec(as(acting, commentOnTask(taskId, markdown))),
    link: (acting: Acting, taskId: string, targetId: string, kind: string) =>
      exec(as(acting, linkTaskFor(taskId, targetId, kind))),
  })

  const docsService = (exec: Exec) => ({
    get: (userId: string, docId: string) => exec(viewing(userId, getDocFor(docId))),
    create: (acting: Acting, input: Parameters<ServerHost["docs"]["create"]>[1]) =>
      exec(as(acting, createDocFor(input))),
    rename: (acting: Acting, docId: string, title: string) =>
      exec(as(acting, renameDocFor(docId, title))),
    content: (userId: string, docId: string) => exec(viewing(userId, docContentFor(docId))),
    comment: (
      acting: Acting,
      docId: string,
      input: { readonly markdown: string; readonly quote?: string },
    ) => exec(as(acting, commentOnDocFor(docId, input))),
    paragraph: (userId: string, docId: string, quote: string) =>
      exec(viewing(userId, paragraphFor(docId, quote))),
    editParagraph: (
      acting: Acting,
      docId: string,
      input: Parameters<ServerHost["docs"]["editParagraph"]>[2],
    ) => exec(as(acting, editParagraphFor(docId, input))),
    unlinkedMentions: (userId: string, docId: string) =>
      exec(viewing(userId, unlinkedMentionsFor(docId))),
    linkMention: (acting: Acting, docId: string, sourceId: string) =>
      exec(as(acting, linkMentionFor(docId, sourceId))),
    edit: (
      acting: Acting,
      docId: string,
      input: { readonly markdown: string; readonly baseContentHash?: string },
    ) => exec(as(acting, editDocFor(docId, input))),
  })

  const chatService = (exec: Exec) => ({
    get: (userId: string, messageId: string) => exec(viewing(userId, getMessageFor(messageId))),
    post: (
      acting: Acting,
      channelId: string,
      markdown: string,
      options?: { readonly threadRootId?: string },
    ) => exec(as(acting, postMessageFor(channelId, markdown, options?.threadRootId))),
    edit: (acting: Acting, messageId: string, markdown: string) =>
      exec(as(acting, editMessageFor(messageId, markdown))),
    recent: (
      userId: string,
      channelId: string,
      limit: number,
      options?: { readonly threadRootId?: string },
    ) => exec(viewing(userId, recentMessagesFor(userId, channelId, limit, options?.threadRootId))),
  })

  /** Outside a component transaction: each call is its own command. */
  const direct: Exec = (effect) => run(effect)

  const transaction = <A>(body: (tx: ComponentTransaction) => Promise<A>): Promise<A> => {
    const scope = CommandScope.of({
      name: "component.transaction",
      events: [],
      trailEntries: 0,
      outer: true,
    })
    const touched = new Set<string>()
    return run(
      Effect.gen(function* () {
        const bus = yield* EventBus
        const result = yield* scoped(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient
            const inner = yield* Effect.context<ApplicationServices | SqlClient.SqlClient>()
            // Core's statements run with core's search path, so a table of the component's own
            // named like one of core's (Mail's `messages`) is never the one they read or write.
            const inCore: Exec = (effect) =>
              Effect.runPromiseWith(inner)(
                Effect.acquireUseRelease(
                  sql`select set_config('search_path', 'public', true)`,
                  () => effect.pipe(Effect.provideService(CommandScope, scope)),
                  () =>
                    sql`select set_config('search_path', ${searchPath}, true)`.pipe(Effect.orDie),
                ),
              ).catch((error: unknown) => {
                throw error instanceof Error ? error : new Error(messageOf(error))
              })
            const tx: ComponentTransaction = {
              ...queriesIn(inner),
              items: itemsService(inCore, touched),
              references: setReferences(inCore),
              tasks: tasksService(inCore),
              docs: docsService(inCore),
              chat: chatService(inCore),
              emit: async (name, data) => {
                scope.events.push(emitted(name, data))
              },
            }
            const value = yield* transactionBody(() => body(tx))
            // Durable subscribers get the transaction's events from rows it commits with them.
            yield* (yield* DurableOutbox).write(scope.events)
            return value
          }),
        )
        yield* bus.publish(scope.events)
        // Its rows for the items are committed now, so their `index` answers are complete. The
        // work is done: a failure here is logged, not thrown at it.
        if (touched.size > 0) {
          yield* reindexing([...touched]).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Indexing the items of a transaction failed", cause).pipe(
                Effect.annotateLogs({ component: id }),
              ),
            ),
          )
        }
        return result
      }),
    )
  }

  const declaredService = (
    list: Readonly<Record<string, string>> | undefined,
    ref: ServiceRef<never>,
    what: string,
  ) => {
    const range = list?.[ref.id]
    if (range === undefined) throw new Error(`Service ${ref.id} is not declared in ${what}`)
    return range
  }

  /**
   * Calls into another component's functions (`target` answers them at call time, `undefined`
   * once they are gone): time limited, refused once it stops, a person's handle among the
   * arguments made that component's own.
   */
  const callProxy = <T extends object>(
    service: string,
    target: () =>
      | { readonly entry: HostEntry; readonly impl: Record<string, unknown> | undefined }
      | undefined,
  ): T =>
    new Proxy({} as T, {
      get: (_target, property) => {
        // Not a thenable: `await host.services.require(ref)` gives the proxy itself.
        if (property === "then" || typeof property !== "string") return undefined
        return (...args: ReadonlyArray<unknown>) => {
          const found = target()
          if (found === undefined || found.entry.closed || found.impl === undefined) {
            return Promise.reject(new ServiceUnavailable(service))
          }
          const { entry: callee, impl } = found
          const method = impl[property]
          if (typeof method !== "function") {
            return Promise.reject(new Error(`${service} has no function ${property}`))
          }
          return withTimeout(
            async () =>
              (await method.apply(
                impl,
                crossHandles({ id, permissions: manifest.permissions }, callee.id, args),
              )) as unknown,
            limits.serviceMs,
            `${service}.${property}`,
          ).catch((error: unknown) => {
            if (error instanceof TimedOut) {
              context.log(id, "warn", `Service call ${service}.${property} timed out`)
            }
            throw error
          })
        }
      },
    })

  /** Calls into a provider's service whose version `range` accepts. */
  const serviceProxy = <T extends object>(service: string, range: string): T =>
    callProxy<T>(service, () => {
      const provider = context.provider(service)
      const version = parseVersion(provider?.manifest.provides?.[service] ?? "")
      const wanted = parseRange(range)
      return provider === undefined ||
        version === null ||
        wanted === null ||
        !satisfies(version, wanted)
        ? undefined
        : {
            entry: provider,
            impl: provider.services.get(service) as Record<string, unknown> | undefined,
          }
    })

  return {
    id,
    version: entry.version,
    url: context.url,
    log: {
      info: (message, details) => context.log(id, "info", message, details),
      warn: (message, details) => context.log(id, "warn", message, details),
      error: (message, error) => context.log(id, "error", message, error),
    },
    db,
    transaction,
    secrets: {
      get: (name) => run(readSecret(id, name)),
      set: (name, value) => run(writeSecret(id, name, value)),
      delete: (name) => run(removeSecret(id, name)),
      forUser: (userId) => ({
        get: (name) => run(readSecret(id, name, userId)),
        set: (name, value) => run(writeSecret(id, name, value, userId)),
        delete: (name) => run(removeSecret(id, name, userId)),
      }),
    },
    settings: {
      workspace: settingsScope({ scope: "workspace" }),
      user: (userId) => {
        if (!Schema.is(UserId)(userId)) throw new Error("userId is not a member id")
        return settingsScope({ scope: "user", userId })
      },
      project: (projectId) => {
        if (!Schema.is(ProjectId)(projectId)) throw new Error("projectId is not a project id")
        return settingsScope({ scope: "project", projectId })
      },
      onChange: (handler) =>
        register("settings handler", () => entry.settingsHandlers.push(handler)),
    },
    links: {
      provide: (linkId, provider) =>
        register("link provider", () => {
          if (typeof provider?.parse !== "function" || typeof provider.resolve !== "function") {
            throw new Error("A link provider has parse and resolve functions")
          }
          entry.links.set(declaredLink(linkId), provider)
        }),
      invalidate: (linkId, keys) =>
        run(invalidateComponentLinks(id, declaredLink(linkId), { keys })),
      invalidateViewer: (userId, linkId, keys) =>
        run(
          invalidateComponentLinks(id, declaredLink(linkId), {
            viewer: userId,
            ...(keys === undefined ? {} : { keys }),
          }),
        ),
    },
    people: {
      get: (userId) => run(findMember(userId)),
      can: (userId, action, itemId) => run(memberCan(userId, action, itemId)),
      allowed: (userId, action, itemIds) => run(memberAllowed(userId, action, itemIds)),
      holds: (userId, permission, projectId) =>
        (contributes.permissions ?? []).some((declared) => declared.name === permission)
          ? run(memberHolds(userId, `${id}:${permission}` as Permission, projectId ?? null))
          : isWorkspaceCapability(permission)
            ? run(memberHolds(userId, permission, projectId ?? null))
            : Promise.reject(
                new Error(
                  `Permission ${permission} is neither declared in contributes.permissions nor one of core's`,
                ),
              ),
      team: (teamId) => run(teamFor(teamId)),
      teams: (viewerId) => run(teamsSeenBy(viewerId)),
      exports: (handler) => register("export", () => entry.exports.push(handler)),
      search: (viewerId, text, limit) => run(searchMembers(viewerId, text, limit)),
    },
    http: {
      route: (method, path, handler, options) =>
        register("route", () =>
          entry.routes.push(context.compile(method, path, handler, options?.maxBodyBytes, "route")),
        ),
      hook: (method, path, handler, options) =>
        register("hook", () =>
          entry.hooks.push(context.compile(method, path, handler, options?.maxBodyBytes, "hook")),
        ),
      availability: (handler) => register("availability", () => (entry.availability = handler)),
    },
    jobs: {
      handle: (name, handler, options) =>
        register("job handler", () => {
          const ms = options?.timeLimitMs ?? limits.jobMs
          if (!Number.isInteger(ms) || ms <= 0 || ms > limits.jobMaxMs) {
            throw new Error(`timeLimitMs is a whole number of ms up to ${limits.jobMaxMs}`)
          }
          entry.jobs.set(declaredJob(name), { run: handler, ms })
        }),
      enqueue: (name, data, options) =>
        run(
          Effect.flatMap(Jobs, (jobs) =>
            jobs.enqueue(
              componentJob,
              {
                component: id,
                job: declaredJob(name),
                data: JSON.parse(JSON.stringify(data ?? null)),
              },
              {
                // The worker runs one job of a group at a time.
                group: id,
                ...(options?.startAfter === undefined ? {} : { startAfter: options.startAfter }),
                ...(options?.singletonKey === undefined
                  ? {}
                  : { singletonKey: `${id}:${name}:${options.singletonKey}` }),
              },
            ),
          ),
        ),
      schedule: (name, cron, data) =>
        run(
          Effect.flatMap(Jobs, (jobs) =>
            jobs.schedule(
              componentJob,
              cron,
              {
                component: id,
                job: declaredJob(name),
                data: JSON.parse(JSON.stringify(data ?? null)),
                // A run that finds the component stopped is dropped, not kept.
                scheduled: true,
              },
              { key: componentScheduleKey(id, name), group: id },
            ),
          ),
        ),
    },
    events: {
      on: (
        typeOrRef: string | EventRef<object>,
        handler: EventHandler,
        options?: ComponentEventOptions,
      ) => {
        const type = typeof typeOrRef === "string" ? typeOrRef : typeOrRef.type
        const durable = options?.durable === true
        register(
          `Event handler for ${type}`,
          () => {
            const handlers = entry.events.get(type) ?? []
            handlers.push({ handler: handler as EventHandler, durable })
            entry.events.set(type, handlers)
          },
          (contributes.events?.subscribe ?? []).some(
            (event) => event.type === type && (event.durable ?? false) === durable,
          ),
        )
      },
      emit: (name, data) =>
        run(
          Effect.gen(function* () {
            const event = emitted(name, data)
            const transactions = yield* Transactions
            const outbox = yield* DurableOutbox
            yield* transactions.withTransaction(outbox.write([event]))
            yield* (yield* EventBus).publish([event])
          }),
        ),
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
            kind:
              notification.kind === undefined
                ? null
                : storedNotificationKind(manifest, notification.kind),
            entityId: notification.itemId ?? null,
            link:
              notification.link === undefined
                ? null
                : { id: declaredLink(notification.link.id), key: notification.link.key },
          }).pipe(Effect.asVoid),
        ),
    },
    realtime: {
      publish: (audience, topic, data) =>
        run(
          publishComponentRealtime(
            id,
            audience.to === "readers" ? { to: "readers", entityId: audience.itemId } : audience,
            topic,
            data,
          ),
        ),
    },
    search: {
      provide: (provider) =>
        register(
          "A search provider",
          () => (entry.search = provider),
          contributes.search !== undefined,
        ),
      rank: (ranker) =>
        register("A search ranker", () => (entry.ranker = ranker), contributes.ranker === true),
    },
    trail: {
      record: ({ action, as: acting, details }) =>
        run(as(acting, recordComponentTrail(id, { action, details }))),
    },
    net: {
      resolvePublic: context.resolvePublic,
      fetch: async (url, init) => {
        declared("network", "host.net.fetch")
        return netFetch(url, init)
      },
    },
    services: {
      provide: (ref, impl) =>
        register("service", () => {
          const version = manifest.provides?.[ref.id]
          if (version === undefined)
            throw new Error(`Service ${ref.id} is not declared in provides`)
          if (ref.version === undefined) {
            throw new Error(
              `Service ${ref.id} is provided with its version: serviceRef(id, version)`,
            )
          }
          if (version !== ref.version) {
            throw new Error(
              `Service ${ref.id} is declared at ${version}, provided at ${ref.version}`,
            )
          }
          entry.services.set(ref.id, impl)
        }),
      require: <T extends object>(ref: ServiceRef<T>) =>
        serviceProxy<T>(ref.id, declaredService(manifest.requires, ref as never, "requires")),
      optional: <T extends object>(ref: ServiceRef<T>) => {
        const range = declaredService(manifest.optional, ref as never, "optional")
        const proxy = serviceProxy<T>(ref.id, range)
        return {
          get current() {
            const provider = context.provider(ref.id)
            return provider === undefined || provider.closed ? undefined : proxy
          },
        }
      },
      implement: (ref, impl) =>
        register("implementation", () => {
          if (manifest.implements?.[ref.id] === undefined) {
            throw new Error(`Extension point ${ref.id} is not declared in implements`)
          }
          entry.implementations.set(ref.id, impl)
        }),
      implementations: <I extends object>(ref: ExtensionRef<I>) => {
        const version = parseVersion(manifest.provides?.[ref.id] ?? "")
        if (version === null) {
          throw new Error(`Extension point ${ref.id} is not declared in provides`)
        }
        return context
          .implementers(ref.id)
          .filter((implementer) => {
            const wanted = parseRange(implementer.manifest.implements?.[ref.id] ?? "")
            return !implementer.closed && wanted !== null && satisfies(version, wanted)
          })
          .map((implementer) => ({
            componentId: implementer.id,
            service: callProxy<I>(ref.id, () => {
              const current = context.implementers(ref.id).find((one) => one === implementer)
              return current === undefined
                ? undefined
                : {
                    entry: current,
                    impl: current.implementations.get(ref.id) as
                      | Record<string, unknown>
                      | undefined,
                  }
            }),
          }))
      },
    },
    hooks: {
      before: (name, handler, options) =>
        register(
          `Hook ${name}`,
          () =>
            entry.beforeHooks.push({
              name,
              priority: options?.priority ?? 0,
              handler: handler as BeforeHookEntry["handler"],
            }),
          (contributes.hooks ?? []).includes(name),
        ),
      transform: (name, transformer) =>
        register(
          `Transformer ${name}`,
          () =>
            entry.transformers.set(
              name,
              transformer as (value: never, context: never) => Promise<unknown>,
            ),
          (contributes.transformers ?? []).includes(name),
        ),
    },
    items: {
      define: (type, impl) =>
        register(
          `Item type ${type}`,
          () => entry.itemTypes.set(type, impl),
          (contributes.itemTypes ?? []).some((declared) => declared.name === type),
        ),
      readableSql: (userId, column) => readableCondition(userId as never, column),
      titled: (type, titles) => run(titledItemsOf(id, type, titles)),
      ...itemsService(direct),
    },
    richText: {
      mask: (userId, texts) => run(viewing(userId, maskedTexts(texts))),
      store: (acting, text, previous) => run(as(acting, storedText(text, previous))),
      resolveLinks: (userId, markdown) => run(viewing(userId, linkedMarkdownFor(markdown))),
    },
    references: {
      ...setReferences(direct),
      from: (userId, itemIds) => run(itemReferences(userId, itemIds, "from")),
      to: (userId, itemIds) => run(itemReferences(userId, itemIds, "to")),
      page: (userId, query) => run(itemReferencePage(userId, query)),
    },
    tags: {
      of: (userId, itemIds) => run(itemTags(userId, itemIds)),
      items: (userId, paths, limit) => run(taggedItems(userId, paths, limit)),
    },
    tasks: tasksService(direct),
    docs: docsService(direct),
    chat: chatService(direct),
    projects: {
      get: (userId, projectId) => run(viewing(userId, getProjectFor(projectId))),
      list: (userId) => run(viewing(userId, listProjectsFor)),
      channel: (userId, projectId) => run(projectChannelFor(userId, projectId)),
    },
    files: { get: (userId, fileId) => run(fileFor(userId, fileId)) },
    self,
    delegations: {
      grant: (person, purpose) => run(as(person, grantDelegation.execute({ purpose }))),
      use: (delegationId) =>
        run(
          Effect.map(useDelegation(id, delegationId), (userId) =>
            makePerson(id, userId, false, { delegationId }),
          ),
        ),
      revoke: (delegationId) => run(as(self, Effect.asVoid(revokeDelegation(delegationId)))),
      list: () => run(componentDelegations(id)),
      onRevoked: (handler) =>
        register("revocation handler", () => entry.revokedHandlers.push(handler)),
    },
    cli: {
      command: (name, handler) =>
        register(
          `Command ${name}`,
          () => entry.cli.set(name, handler),
          (contributes.cli ?? []).some((declared) => declared.name === name),
        ),
    },
    auth: {
      provider: (definition) =>
        register("sign-in provider", () => {
          if (contributes.signIn !== true || manifest.phase !== "boot") {
            throw new Error(
              'A sign-in provider is a boot component declaring it: "phase": "boot" and contributes.signIn',
            )
          }
          if (entry.signIn !== undefined) throw new Error("A component has one sign-in provider")
          entry.signIn = definition
        }),
      fetch: (url, init) =>
        entry.closed
          ? Promise.reject(stopped())
          : entry.phase === "register"
            ? Promise.reject(registering())
            : Effect.runPromise(Effect.result(context.providerHttp.fetch(url, init))).then(
                (result) => {
                  if (result._tag === "Success") return result.success
                  const error: AuthFetchError = Object.assign(
                    new Error(`${url} could not be reached: ${result.failure.reason}`),
                    { code: result.failure.reason },
                  )
                  throw error
                },
              ),
    },
    seed: (handler) =>
      register("Demo data", () => entry.seeds.push(handler), contributes.seed === true),
  }
}

export const declaredSchedule = (entry: HostEntry) =>
  (entry.manifest.contributes?.jobs ?? []).filter(
    (job): job is { readonly name: string; readonly schedule: string } =>
      job.schedule !== undefined,
  )
