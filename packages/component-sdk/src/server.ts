/**
 * The server side of a component, API version 2. The package's server bundle default-exports
 * `defineComponent({ register, activate })`. The host first calls every enabled component's
 * `register` (handlers only: no I/O), then `activate` in dependency order, providers before the
 * components that require them. What the code registers must be what `audit-component.json`
 * declares; the host refuses to start a component whose registrations differ.
 *
 * The API is promises and plain data, so a component depends on neither the app's libraries nor
 * their versions. Its types import the app's event shapes, which erase at build time.
 */
import type { DomainEvent } from "@audit/domain/events"
import type {
  BeforeHookName,
  BeforeHookPayloads,
  SubscribableEvent,
  TransformerName,
  TransformerValues,
} from "@audit/domain/components/hooks"
import type { LocalizedText } from "./manifest.ts"

export type { BeforeHookName, SubscribableEvent, TransformerName }

export interface ComponentLogger {
  readonly info: (message: string, details?: Readonly<Record<string, unknown>>) => void
  readonly warn: (message: string, details?: Readonly<Record<string, unknown>>) => void
  readonly error: (message: string, error?: unknown) => void
}

export interface ComponentQueries {
  /** Runs one statement with `$1`-style parameters. */
  readonly query: <Row extends object = Record<string, unknown>>(
    text: string,
    params?: ReadonlyArray<unknown>,
  ) => Promise<ReadonlyArray<Row>>
}

/**
 * The component's own Postgres schema, first on the search path: `select * from messages` reads its
 * table. Tables come from the package's migrations.
 */
export interface ComponentDatabase extends ComponentQueries {
  /** Commits when `run` resolves, rolls back when it rejects. Its own SQL only. */
  readonly transaction: <A>(run: (tx: ComponentQueries) => Promise<A>) => Promise<A>
}

/**
 * Values sealed under the server secret, such as a token; `audit rotate-secret` re-seals them.
 * Names are 1 to 200 letters, digits, `.`, `_`, `:` or `-`; a value is at most 64 KB.
 */
export interface SealedValues {
  readonly get: (name: string) => Promise<string | null>
  readonly set: (name: string, value: string) => Promise<void>
  readonly delete: (name: string) => Promise<void>
}

/** The component's own secrets, and each person's next to them. */
export interface ComponentSecrets extends SealedValues {
  /**
   * One person's secrets, such as their token for an outside service. Sealed for that person
   * alone; while they are deactivated `get` answers `null` and `set` is refused, and deleting
   * them deletes their secrets in every component, enabled or not.
   */
  readonly forUser: (userId: string) => SealedValues
}

export type ComponentUserRole = "owner" | "admin" | "member" | "guest"

export interface ComponentUser {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly role: ComponentUserRole
  readonly locale: string
}

/** A team as `host.people.teams` lists it: workspace-wide (`projectId` null) or a project's. */
export interface ComponentTeam {
  readonly id: string
  readonly name: string
  readonly projectId: string | null
}

/** A member found by `people.search`, as the viewer may see them. */
export interface ComponentUserMatch extends Omit<ComponentUser, "email"> {
  /** `null` unless the viewer may see it in the app: admins and the owner, or their own. */
  readonly email: string | null
}

/**
 * Who a write is made as. Only the host makes these: a route gets the signed-in person
 * (`request.person`), a job gets one from a stored delegation (`host.delegations.use`), and
 * `host.self` is the component itself. A request body or a hook's input can never name the person.
 */
export interface Acting {
  readonly kind: "person" | "assistant" | "component"
  /** The person whose rights apply; `null` for the component itself. */
  readonly userId: string | null
}

export interface Person extends Acting {
  readonly kind: "person" | "assistant"
  readonly userId: string
  /**
   * The same person with the AI's identity: for edits an assistant made for them. The audit log
   * shows them as the AI's. It may create and update, move, post and notify, but not grant or
   * revoke access, delegate, delete, edit messages or write audit entries; the messages and
   * comments it writes are marked `assistedBy`. Needs the `assistant` permission.
   */
  readonly assistant: () => Person
}

export interface ComponentPeople {
  /**
   * `null` for someone who is not an active member. It includes the email for the component's own
   * use; do not show it to anyone who cannot see it in the app (see `people.search`).
   */
  readonly get: (userId: string) => Promise<ComponentUser | null>
  /** Whether the person may do `action` (such as `doc.read`) on an item. */
  readonly can: (userId: string, action: string, itemId: string) => Promise<boolean>
  /**
   * The ids among `itemIds` (at most 1,000) the person may do `action` on: `can` for a list, in one
   * query instead of one for each item.
   */
  readonly allowed: (
    userId: string,
    action: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<string>>
  /**
   * Whether an active member holds one of the component's own permissions, by its declared name
   * (`book` for `rooms:book`), or one of core's workspace permissions by its name (`teams.manage`):
   * from their built-in role's defaults or a role assigned to them or their team. With
   * `projectId`, a role assigned on that project counts too.
   */
  readonly holds: (userId: string, permission: string, projectId?: string) => Promise<boolean>
  /**
   * A live team, workspace-wide (`projectId` null) or a project's own; `null` for anything else.
   * What an invitation to it reaches: its members, as grants to the team give them.
   */
  readonly team: (
    teamId: string,
  ) => Promise<{ readonly id: string; readonly projectId: string | null } | null>
  /**
   * The teams `viewerId` may see, as the app lists them to that person: every workspace team, and
   * the own teams of projects they may see. By name; none for an unknown or deactivated viewer.
   */
  readonly teams: (viewerId: string) => Promise<ReadonlyArray<ComponentTeam>>
  /**
   * Adds sections of its own (`{ events: [...] }`) to a person's export of their data, while it
   * runs; what it returns must be JSON and only what that person may see. Its declared
   * `personalData` tables are exported in any case.
   */
  readonly exports: (
    handler: (userId: string) => Promise<Readonly<Record<string, unknown>>>,
  ) => void
  /**
   * Active members as the app's member directory shows them to `viewerId`, emails only where the
   * viewer may see them. Matches `query` in names and visible emails; at most `limit` (1 to 50).
   */
  readonly search: (
    viewerId: string,
    query: string,
    limit: number,
  ) => Promise<ReadonlyArray<ComponentUserMatch>>
}

export interface ComponentRequest {
  readonly request: Request
  /** Values of `:name` path segments. */
  readonly params: Readonly<Record<string, string>>
  readonly query: URLSearchParams
}

export interface ComponentUserRequest extends ComponentRequest {
  readonly user: ComponentUser
  /**
   * The signed-in person, to act as in core services. It works until `signal` fires; after that
   * every call through it is refused.
   */
  readonly person: Person
  /**
   * Fires when this request's hold on the person ends: its response (a streamed body included) is
   * done or cancelled, their session, membership, role or rights end or change, or they may no
   * longer read an item passed to `endWhenUnreadable`. Stop the work it started; `person` ends at
   * the same moment.
   */
  readonly signal: AbortSignal
  /**
   * Ends this request's hold (`signal`, `person`, a streamed body) as soon as the person may no
   * longer read any of `itemIds`: removed from the channel or project, access revoked, the item
   * deleted. Checked at once, on every access change, and within a minute otherwise. Call it with
   * the items a streamed answer draws from; calls add to the list.
   */
  readonly endWhenUnreadable: (itemIds: ReadonlyArray<string>) => void
}

export type ComponentMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

export interface ComponentRouteOptions {
  /**
   * The largest request body the route takes, in bytes. A larger one is refused with 413 before
   * or while it is read. Routes default to 10 MiB and hooks to 1 MiB; at most 100 MiB.
   */
  readonly maxBodyBytes?: number
}

export interface ComponentHttp {
  /** Serves `/api/components/<id><path>` to signed-in members. */
  readonly route: (
    method: ComponentMethod,
    path: string,
    handler: (request: ComponentUserRequest) => Promise<Response>,
    options?: ComponentRouteOptions,
  ) => void
  /**
   * Serves `/hooks/<id><path>` to anyone, without a session or an origin check, and a declared
   * alias at its own path. The handler must verify the caller, for example by a signature.
   */
  readonly hook: (
    method: ComponentMethod,
    path: string,
    handler: (request: ComponentRequest) => Promise<Response>,
    options?: ComponentRouteOptions,
  ) => void
  /**
   * What the interface learns of this component for a person when it starts, as the
   * `availability` of its entry in `GET /api/components`: whether it is there for them (the
   * assistant: whether there is AI), so the interface asks no component one by one before it
   * draws. Any JSON value. Asked for every person who loads the interface, alongside the other
   * components, and cut off after 2 seconds (then, or when it throws, `null`): keep it to a read
   * or two. Without it, the entry's `availability` is `null`.
   */
  readonly availability: (handler: (userId: string) => Promise<unknown>) => void
}

/** What a job run gets besides its data. */
export interface ComponentJobContext {
  /** Aborted when the run passes its time limit or the component stops. */
  readonly signal: AbortSignal
}

export interface ComponentJobHandlerOptions {
  /** How long one run may take, in milliseconds: 2 minutes by default, at most 10 minutes. */
  readonly timeLimitMs?: number
}

export interface ComponentJobOptions {
  readonly startAfter?: Date
  /** At most one job per key waiting to run. */
  readonly singletonKey?: string
}

/**
 * Jobs run at least once: a run that fails, passes its time limit, or is cut short by a restart
 * runs again (up to 5 retries, 30 seconds apart and doubling), so handlers must be safe to repeat.
 * A component runs one job at a time. While it is disabled, enqueued jobs wait and scheduled runs
 * are skipped. Every job is declared in `contributes.jobs`.
 */
export interface ComponentJobs {
  readonly handle: (
    name: string,
    handler: (data: unknown, context: ComponentJobContext) => Promise<void>,
    options?: ComponentJobHandlerOptions,
  ) => void
  /** `data` must be JSON. */
  readonly enqueue: (name: string, data: unknown, options?: ComponentJobOptions) => Promise<void>
  /**
   * Enqueues `name` on a cron schedule (UTC) while the component is enabled. A job declared with
   * a `schedule` in the manifest is scheduled by the host; this sets another one at run time.
   */
  readonly schedule: (name: string, cron: string, data?: unknown) => Promise<void>
}

/** The app's domain events a component may subscribe to, by name. */
export type DomainEvents = {
  readonly [K in SubscribableEvent]: Extract<DomainEvent, { readonly _tag: K }>
}

export interface ComponentEvent<Data = Readonly<Record<string, unknown>>> {
  /** Unique per event; a durable event delivered again carries the same id. */
  readonly id: string
  /** `TaskChanged`, or another component's `<id>:<name>`. */
  readonly type: string
  readonly entityId: string | null
  readonly projectId: string | null
  readonly actorId: string | null
  readonly data: Data
}

type EventData<K extends string> = K extends SubscribableEvent
  ? Omit<DomainEvents[K], "_tag" | "entityId" | "projectId" | "actorId">
  : Readonly<Record<string, unknown>>

export interface ComponentEventOptions {
  /**
   * Queued in the same transaction as the change and delivered at least once, with the same `id`
   * each time, also across crashes and while the component is stopped; events about one item in
   * the order they committed. Without it delivery is best effort, after commit, on this instance
   * only.
   */
  readonly durable?: boolean
}

export interface ComponentEvents {
  /** Handles a domain event by name, or another component's event by name or `eventRef`. */
  readonly on: {
    <K extends SubscribableEvent | `${string}:${string}`>(
      type: K,
      handler: (event: ComponentEvent<EventData<K>>) => Promise<void>,
      options?: ComponentEventOptions,
    ): void
    <Data extends object>(
      ref: EventRef<Data>,
      handler: (event: ComponentEvent<Data>) => Promise<void>,
      options?: ComponentEventOptions,
    ): void
  }
  /**
   * Publishes one of its declared events (`contributes.events.emit`) as `<id>:<name>` to other
   * components. Inside `host.transaction` it goes out only if that commits.
   */
  readonly emit: (name: string, data: Readonly<Record<string, unknown>>) => Promise<void>
}

export interface ComponentNotification {
  readonly userId: string
  readonly title: string
  readonly body?: string
  /** Page path below `/x/<id>` the notification opens. */
  readonly path: string
  /** Notifications with the same key within five minutes fold into one. */
  readonly groupKey?: string
  /**
   * One of its declared notification kinds, by its own name, so each person's switch for it
   * applies. With `itemId`, the recipient must be able to read that item.
   */
  readonly kind?: string
  readonly itemId?: string
  /**
   * An outside thing it is about, by one of its link providers and that provider's key. `{link}`
   * in the title or body becomes the card's title for each recipient who may see it, and a
   * neutral "a linked item" for the others; only the key is stored with the notification.
   */
  readonly link?: { readonly id: string; readonly key: string }
}

export interface ComponentNotifications {
  /** Delivers to the inbox, push and email, by the person's own settings and quiet hours. */
  readonly send: (notification: ComponentNotification) => Promise<void>
}

/** Whose open tabs a realtime push reaches. */
export type RealtimeAudience =
  | { readonly to: "user"; readonly userId: string }
  /** Everyone who can read the item, checked per subscriber. */
  | { readonly to: "readers"; readonly itemId: string }
  | { readonly to: "workspace" }

export interface ComponentRealtime {
  /** Tells the audience's open tabs that `topic` changed. Send ids, never private content. */
  readonly publish: (audience: RealtimeAudience, topic: string, data?: unknown) => Promise<void>
}

export interface ComponentSearchHit {
  readonly id: string
  readonly title: string
  /** Plain text. */
  readonly snippet: string
  readonly path: string
  readonly updatedAt: Date
}

/** A core item ranked by a component, such as by semantic closeness. */
export interface RankedItem {
  readonly itemId: string
  /** Higher is better; only the order counts, since core fuses rankings by rank. */
  readonly score: number
}

export interface ComponentSearch {
  /** Results of its own for one person; return only what they may see. Slow providers are cut off. */
  readonly provide: (
    search: (input: {
      readonly userId: string
      readonly text: string
      readonly limit: number
    }) => Promise<ReadonlyArray<ComponentSearchHit>>,
  ) => void
  /**
   * Ranks core items for a query; core fuses the ranking with its own and keeps only what the
   * person may read.
   */
  readonly rank: (
    ranker: (input: {
      readonly userId: string
      readonly text: string
      readonly limit: number
    }) => Promise<ReadonlyArray<RankedItem>>,
  ) => void
}

export interface ComponentTrail {
  /** Writes an audit log entry as `component.<id>.<action>`, as `as`. */
  readonly record: (entry: {
    readonly action: string
    readonly as: Acting
    readonly details: Readonly<Record<string, unknown>>
  }) => Promise<void>
}

export interface ComponentNet {
  /**
   * The public addresses of a host name a person typed. Rejects with `code: "unresolved"` or
   * `code: "not_public"`. Connect to a returned address, not to the name again.
   */
  readonly resolvePublic: (hostname: string) => Promise<ReadonlyArray<string>>
  /**
   * A request to an outside server under the address policy; needs the `network` permission.
   * https to public addresses only, connected to the address checked; a host and port the operator
   * lists for this component in `COMPONENT_PRIVATE_HOSTS` (`<component>=<host>:<port>`) may also be
   * private and plain http, a link-local address never.
   * Redirects come back as they are (status 3xx, `Location`): follow one with another call, which
   * is checked again. Rejects with a `ComponentNetError`.
   */
  readonly fetch: (url: string, init?: ComponentFetchInit) => Promise<Response>
}

/**
 * What `host.net.fetch` sends: the standard request fields. Nothing else is passed on, so no
 * runtime option (a Unix socket, a proxy, TLS settings) can route around the address check, and no
 * proxy from the environment is used.
 */
export interface ComponentFetchInit {
  readonly method?: string
  readonly headers?: NonNullable<RequestInit["headers"]>
  readonly body?: NonNullable<RequestInit["body"]> | null
  readonly signal?: AbortSignal
  /**
   * How long the whole call may take, from the lookup to the last byte of the body: 30 seconds by
   * default, at most 5 minutes. Past it the call, or reading the body, rejects with `timeout`.
   */
  readonly timeoutMs?: number
  /**
   * The largest answer it reads, counted after decompression: 10 MiB by default, at most 100 MiB.
   * Past it reading the body rejects with `too_large`.
   */
  readonly maxBytes?: number
}

export interface ComponentNetError extends Error {
  /**
   * `refused`: not https, credentials in the URL, not a URL or a limit out of range; retrying will
   * not help. `timeout` and `too_large`: past `timeoutMs` or `maxBytes`.
   */
  readonly code: "unresolved" | "not_public" | "refused" | "timeout" | "too_large"
}

// --- Links to outside things -----------------------------------------------------------------

export type LinkTone = "open" | "progress" | "done" | "closed" | "draft" | "danger" | "neutral"

/**
 * What a viewer sees of an outside thing. Before it keeps a card, the host cuts long texts, drops
 * control characters and the marks that hide or reorder text, addresses that are not `http(s)` and
 * icon names that are not lowercase letters, digits and dashes, and keeps the whole card under
 * 16 KB of JSON by dropping the last people, labels or fields. Avatars load through its own proxy.
 */
export interface LinkCard {
  /**
   * What sort of thing (`Issue`, `Pull request`). This, the status label and the field labels are
   * the component's own words: each may be a `LocalizedText`, and every reader sees theirs.
   */
  readonly kind: LocalizedText
  readonly title: string
  /** Such as `octo/repo #12`. */
  readonly subtitle?: string
  /** Where it opens. */
  readonly url: string
  /** A Lucide icon name. */
  readonly icon?: string
  readonly status?: { readonly label: LocalizedText; readonly tone: LinkTone }
  readonly people?: ReadonlyArray<{
    readonly name: string
    /** `https:` only. */
    readonly avatarUrl?: string
    readonly role?: string
  }>
  /** Colours as `#rrggbb`. */
  readonly labels?: ReadonlyArray<{ readonly name: string; readonly color?: string }>
  readonly fields?: ReadonlyArray<{ readonly label: LocalizedText; readonly value: string }>
  /** ISO 8601. */
  readonly updatedAt?: string
}

/**
 * One viewer's answer for one key. `resource` is what visibility is decided on (a repository):
 * the host keeps the card per key for everyone and the decision per viewer and resource, each
 * for `maxAgeSeconds` (60 by default, at most a day; 0 keeps nothing).
 */
export type LinkResolution =
  | {
      readonly state: "visible"
      readonly card: LinkCard
      readonly resource?: string
      readonly maxAgeSeconds?: number
    }
  /** The viewer may not see it, or it does not exist: they see the address only. */
  | { readonly state: "hidden"; readonly resource?: string; readonly maxAgeSeconds?: number }
  /** The viewer must first connect an account; `path` is a page of the component. */
  | { readonly state: "connect"; readonly label: string; readonly path: string }

export interface LinkProvider {
  /**
   * Its own key for an address that matched one of the provider's patterns, or `null`: 1 to 300
   * printable characters without spaces, stable when the thing is renamed or moved. Synchronous
   * and without I/O, as it runs while a message or doc is saved.
   */
  readonly parse: (url: URL) => string | null
  /**
   * What `userId` may see of each key, in one call. A key left out, an error or passing the time
   * limit (2 s) makes it hidden; `signal` aborts at the limit. Answer `hidden` when unsure.
   */
  readonly resolve: (
    keys: ReadonlyArray<string>,
    userId: string,
    signal: AbortSignal,
  ) => Promise<Readonly<Record<string, LinkResolution>>>
  /** The link picker: things matching `query` that `userId` may see, with their addresses. */
  readonly search?: (
    userId: string,
    query: string,
    limit: number,
    signal: AbortSignal,
  ) => Promise<ReadonlyArray<{ readonly url: string; readonly card: LinkCard }>>
}

export interface ComponentLinks {
  /** Registers the provider declared as `contributes.links[].id`. */
  readonly provide: (id: string, provider: LinkProvider) => void
  /**
   * The things changed (a webhook said so): their cards are fetched again, on every instance, and
   * open tabs showing them are told to reload them (the message carries keys only).
   */
  readonly invalidate: (id: string, keys: ReadonlyArray<string>) => Promise<void>
  /**
   * What one person (or everyone, `"*"`) may see changed, such as access to a repository: their
   * answers for these keys, or for all of the provider's keys, are asked again.
   */
  readonly invalidateViewer: (
    userId: string,
    id: string,
    keys?: ReadonlyArray<string>,
  ) => Promise<void>
}

// --- Settings ----------------------------------------------------------------------------------

export type SettingValue = string | number | boolean | ReadonlyArray<string>

/** The values of one settings form, as the host stored and checked them. */
export interface SettingsScope {
  /** The stored value, else the field's default; a `secret` field gives its value. */
  readonly get: <T extends SettingValue = SettingValue>(key: string) => Promise<T | undefined>
  /** Every field with a value, defaults included. */
  readonly all: () => Promise<Readonly<Record<string, SettingValue>>>
}

export interface SettingsChange {
  readonly scope: "workspace" | "user" | "project"
  /** The person, for `user`. */
  readonly userId?: string
  /** The project, for `project`. */
  readonly projectId?: string
  readonly keys: ReadonlyArray<string>
}

/**
 * The forms declared in `contributes.settings`. People change them through the host's pages (the
 * workspace's by its admins, a project's by its managers, a person's own by that person); the
 * host checks every value against its field, audits the change without secret values and never
 * sends a secret back to a browser.
 */
export interface ComponentSettings {
  readonly workspace: SettingsScope
  readonly user: (userId: string) => SettingsScope
  readonly project: (projectId: string) => SettingsScope
  /** Called after a change on any instance, with the keys that changed. */
  readonly onChange: (handler: (change: SettingsChange) => void | Promise<void>) => void
}

// --- Services between components -------------------------------------------------------------

/**
 * A typed reference to a service one component provides and others require. A consumer names
 * the id only; the version range it accepts is in its manifest (`requires` or `optional`).
 */
export interface ServiceRef<T> {
  /** `<provider id>.<name>`, as in the manifests. */
  readonly id: string
  readonly __type?: (value: T) => T
}

/** The provider's reference: also the version it provides, as in its manifest's `provides`. */
export interface ProvidedService<T> extends ServiceRef<T> {
  readonly version: string
}

/** `serviceRef<T>(id)` for a consumer, `serviceRef<T>(id, version)` for the provider. */
export function serviceRef<T>(id: string): ServiceRef<T>
export function serviceRef<T>(id: string, version: string): ProvidedService<T>
export function serviceRef(
  id: string,
  version?: string,
): ServiceRef<unknown> | ProvidedService<unknown> {
  return version === undefined ? { id } : { id, version }
}

/**
 * A typed reference to an extension point: a service one component owns (it is in the owner's
 * `provides`, with its version) and many others implement (`implements` in theirs). `I` is what
 * each implementation offers.
 */
export interface ExtensionRef<I> {
  /** `<owner id>.<name>`, as in the manifests. */
  readonly id: string
  readonly extension: true
  readonly __type?: (value: I) => I
}

/** `extensionRef<I>(id)`, for the owner and for every implementation alike. */
export const extensionRef = <I extends object>(id: string): ExtensionRef<I> => ({
  id,
  extension: true,
})

/** One running implementation of an extension point, as its owner reaches it. */
export interface Implementation<I> {
  /** The component that implements it. */
  readonly componentId: string
  /** Its functions: each call is time limited and rejects once that component stops. */
  readonly service: I
}

/** A typed reference to another component's event, `<component id>:<name>`. */
export interface EventRef<Data> {
  readonly type: `${string}:${string}`
  readonly __data?: (value: Data) => Data
}

/**
 * Names another component's event with the shape its author documents, so a handler gets typed
 * data: `host.events.on(eventRef<Booked>("rooms:booked"), async (event) => event.data.day)`.
 */
export const eventRef = <Data extends object>(type: `${string}:${string}`): EventRef<Data> => ({
  type,
})

/**
 * What a service call rejects with once its provider stopped (disabled, updated, failed). The
 * consumer stays up; it should treat the service as gone until `optional(...).current` is back.
 */
export interface ServiceUnavailable extends Error {
  readonly code: "service_unavailable"
  readonly service: string
}

export interface ComponentServices {
  /** Offers `impl` under a service the manifest `provides`. Functions only; each call is timed. */
  readonly provide: <T extends object>(ref: ProvidedService<T>, impl: T) => void
  /**
   * A service the manifest `requires`. The host started the provider first; each call is time
   * limited and rejects with `ServiceUnavailable` once the provider stops.
   */
  readonly require: <T extends object>(ref: ServiceRef<T>) => T
  /** A service the manifest lists as `optional`: `current` is `undefined` while it is missing. */
  readonly optional: <T extends object>(ref: ServiceRef<T>) => { readonly current: T | undefined }
  /**
   * Implements another component's extension point, declared in the manifest's `implements`.
   * Functions only; the owner calls them, each call time limited.
   */
  readonly implement: <I extends object>(ref: ExtensionRef<I>, impl: I) => void
  /**
   * The running implementations of one of its own extension points (in its `provides`): those of
   * enabled components whose `implements` range accepts the version it provides, at this moment.
   * Ask again on every use; a component that stops drops out.
   */
  readonly implementations: <I extends object>(
    ref: ExtensionRef<I>,
  ) => ReadonlyArray<Implementation<I>>
}

// --- Hooks -----------------------------------------------------------------------------------

/** Refuses the change; `reject` is shown to the person. */
export interface Veto {
  readonly reject: string
}

/** What each before-hook sees (`input`) and may answer (`result`), besides a `Veto`. */
export type BeforeHooks = BeforeHookPayloads

export interface HookContext {
  /** The person making the change, `null` for the server itself. */
  readonly userId: string | null
  /** Aborted at the hook's time limit (2 seconds). */
  readonly signal: AbortSignal
}

export type Transformers = TransformerValues

/**
 * Before-hooks run on the outermost change only, after its first permission check and before its
 * transaction, in order of `priority` (lower first) then component id. A content hook that throws
 * or takes longer than 2 seconds is skipped; an invite or sign-in hook that does refuses the
 * change. A replayed request (the same idempotency key) runs no hook.
 */
export interface ComponentHooks {
  readonly before: <K extends BeforeHookName>(
    name: K,
    handler: (
      input: BeforeHooks[K]["input"],
      context: HookContext,
    ) => Promise<BeforeHooks[K]["result"] | Veto>,
    options?: { readonly priority?: number },
  ) => void
  /** Changes a value core is about to use; a failing transformer is skipped. */
  readonly transform: <K extends TransformerName>(
    name: K,
    transformer: (value: Transformers[K], context: HookContext) => Promise<Transformers[K]>,
  ) => void
}

// --- Items and core services -----------------------------------------------------------------

export type ItemRole = "viewer" | "commenter" | "editor" | "manager"

/** What core asks of one of the component's item types. */
export interface ItemTypeImpl {
  /**
   * Where each item opens and what it is called, for links, search, notifications and backlinks.
   * Called with ids whose readers were already checked; an id left out has no page.
   */
  readonly routes: (ids: ReadonlyArray<string>) => Promise<
    ReadonlyArray<{
      readonly id: string
      readonly href: string | null
      readonly title?: string
      /** When a dated item takes place (an event's start): links to it show its day. */
      readonly startsAt?: Date | string
    }>
  >
  /**
   * Title and plain text search indexes for each item. Never put a title of something the item's
   * readers may not see in its text.
   */
  readonly index?: (ids: ReadonlyArray<string>) => Promise<
    ReadonlyArray<{
      readonly id: string
      readonly title: string
      readonly text: string
      /**
       * Its rich text, in the editor's JSON (as `docBlocks` and the web editor give it): its
       * mentions, links and wikilinks become the item's references, so backlinks show it and
       * links to outside things are tracked. Indexed when its text is.
       */
      readonly content?: unknown
    }>
  >
  /**
   * The live items whose name is one of `names` (lowercase), whoever may see them: what a written
   * `[[Name]]` may point at. Core keeps those its reader may see; two that answer equally leave
   * the link unresolved.
   */
  readonly named?: (
    names: ReadonlyArray<string>,
  ) => Promise<
    ReadonlyArray<{ readonly id: string; readonly name: string; readonly title: string }>
  >
  /** A plain `[[Title]]` that no doc answers may name one of these (through `named`). */
  readonly namedByTitle?: boolean
}

/** An item as a person may see it. */
export interface ItemSummary {
  readonly id: string
  /** `task`, `doc`, or a component's `<id>:<name>`. */
  readonly type: string
  readonly title: string
  readonly parentId: string | null
  readonly projectId: string | null
}

/** An item as a person may see it, with where it opens: what `items.list` and `describe` answer. */
export interface ItemDescription extends ItemSummary {
  /** The app path it opens at; `null` when it has no page of its own. */
  readonly href: string | null
  /** When a dated item takes place (an event's start); `null` for anything else. */
  readonly startsAt: Date | null
  /** When it last changed. */
  readonly updatedAt: Date
}

/** Which items `items.list` answers: the live ones matching every condition given. */
export interface ItemQuery {
  /** 1 to 100 types: core's (`doc`, `task`, …) and components' (`<id>:<name>`). */
  readonly types: ReadonlyArray<string>
  readonly projectId?: string
  /** Under this item (a folder, a project), at any depth. */
  readonly under?: string
  /** Carrying this tag or one under it: `area` keeps `area/ops` too. Case and a `#` are ignored. */
  readonly tag?: string
  /** Changed in `[updatedFrom, updatedTo)`. */
  readonly updatedFrom?: Date
  readonly updatedTo?: Date
  /** The `next` of the page before; `null` or absent for the first page. */
  readonly after?: string | null
  /** 1 to 5,000 per page; 500 when not given. */
  readonly limit?: number
}

/** One page of `items.list`. */
export interface ItemPage {
  readonly items: ReadonlyArray<ItemDescription>
  /** What to pass as `after` for the next page; `null` after the last. */
  readonly next: string | null
}

/** A registered item type, core's or a running component's. */
export interface ItemTypeInfo {
  /** `doc`, `task`, …, or a component's `<id>:<name>` (or its bare name). */
  readonly type: string
  /** The component that owns it; `null` for core's. */
  readonly componentId: string | null
  /** Grants on it flow down to the items under it. */
  readonly container: boolean
  /** Links may point at it. */
  readonly linkable: boolean
  readonly searchable: boolean
}

/** An item's text as `host.items.text` reads it. */
export interface ItemText {
  readonly id: string
  readonly type: string
  readonly title: string
  /** What search indexed: a doc's text, a task's description, a message's body, an item's `index`. */
  readonly text: string
  readonly parentId: string | null
  readonly projectId: string | null
  readonly restricted: boolean
  readonly deleted: boolean
  /** A thread root's live replies, oldest first; empty for anything else. */
  readonly replies: ReadonlyArray<{ readonly id: string; readonly text: string }>
  /**
   * A doc's text cut at its top-level headings, in order: what a passage cites as
   * `[[Doc#Heading]]`. The part before the first heading has the heading `""`. Absent for
   * anything but a doc.
   */
  readonly sections?: ReadonlyArray<ItemTextSection>
}

/** One part of a doc's text, from a heading to the next. */
export interface ItemTextSection {
  /** The heading's text; `""` for the part before the first heading. */
  readonly heading: string
  /** The heading's block id, which `[[Doc#Heading]]` links name; `null` without one. */
  readonly anchor: string | null
  /** The text under it, the heading itself not included. */
  readonly text: string
}

export interface ItemsService {
  /** The implementation of a declared item type (`contributes.itemTypes`), by its own name. */
  readonly define: (type: string, impl: ItemTypeImpl) => void
  /**
   * The item types registered now: core's and those of the components that run. A disabled
   * component's types are not among them, and nobody sees their items meanwhile.
   */
  readonly types: () => Promise<ReadonlyArray<ItemTypeInfo>>
  /**
   * The live items the person may read that match `query` (any type, core's and components'),
   * most recently changed first, a page at a time: pass `next` back as `after` until it is `null`.
   * An item they may not read is not counted anywhere, so a page tells nothing of it.
   */
  readonly list: (userId: string, query: ItemQuery) => Promise<ItemPage>
  /**
   * The live items among `itemIds` (at most 5,000) the person may read, with where each opens;
   * the others are left out, as if they did not exist.
   */
  readonly describe: (
    userId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<ItemDescription>>
  /**
   * A new item of one of its types, under `parentId` (a project or one of its containers) or in a
   * project. Returns its id. Runs as `as`, who needs the right to create there. Search indexes
   * its title at once and its `index` text once `host.transaction` commits; outside one, call
   * `reindex` after storing what `index` reads.
   *
   * `parentId: null` makes a container of its own outside any project (a person's calendar), which
   * any active member may start: nobody reads it until the component grants it (as `host.self`,
   * in the same transaction).
   */
  readonly create: (
    as: Acting,
    input: {
      readonly type: string
      readonly title: string
      readonly parentId: string | null
      readonly restricted?: boolean
      /**
       * Another of its own items whose creator the new one keeps (the part of a series split
       * off by someone else stays its creator's): rights such as deleting one's own items hang on
       * the creator. Without it, the creator is the person `as` acts for.
       */
      readonly creatorOf?: string
    },
  ) => Promise<string>
  /**
   * Changes its title or restriction, or with an empty patch only marks it changed. Returns its
   * new version; with `options.version`, a change made from another version fails with
   * an error whose `_tag` is `"Conflict"` (someone changed it since it was loaded).
   */
  readonly update: (
    as: Acting,
    itemId: string,
    patch: { readonly title?: string; readonly restricted?: boolean },
    options?: { readonly version?: number },
  ) => Promise<number>
  /**
   * Soft-deletes it and what lies under it, under one time; core's retention purges them later.
   */
  readonly remove: (as: Acting, itemId: string) => Promise<void>
  readonly grant: (
    as: Acting,
    itemId: string,
    to: { readonly userId: string } | { readonly teamId: string },
    role: ItemRole,
  ) => Promise<void>
  readonly revoke: (
    as: Acting,
    itemId: string,
    from: { readonly userId: string } | { readonly teamId: string },
  ) => Promise<void>
  /**
   * An item (any type, core's too) as the person may see it: its type, title, parent and
   * project; `null` when they may not read it or it does not exist.
   */
  readonly get: (userId: string, itemId: string) => Promise<ItemSummary | null>
  /**
   * Which of `itemIds` the person may read, in one query: the filter to put between what
   * `text` read and what a person is shown.
   */
  readonly readable: (
    userId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<string>>
  /**
   * The indexed text of any items (core's, features' and other components'), private, restricted
   * and deleted ones included, read as the system: needs the `content.read_all` permission, which
   * the owner sees at install. At most 200 per call. A thread's root comes with its replies.
   * Nothing here is filtered for anyone: answer a person only about what `readable` keeps for them.
   */
  readonly text: (itemIds: ReadonlyArray<string>) => Promise<ReadonlyArray<ItemText>>
  /**
   * `text` as a person may see it: only the items `userId` may read and that are not deleted, and
   * of a thread only the replies they may read. Needs `content.read_all` too. The safe way to
   * read text for an answer to one person.
   */
  readonly textFor: (
    userId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<ItemText>>
  /**
   * Every live item of a searchable type, core's and components', by id from `after` (exclusive),
   * at most `limit` (1 to 1,000) per page: what an index of its own starts from, or is rebuilt
   * from. Needs `content.read_all`; the ids alone, read their text with `text`.
   */
  readonly scan: (page: {
    readonly after: string | null
    readonly limit: number
  }) => Promise<ReadonlyArray<{ readonly id: string; readonly type: string }>>
  /**
   * A SQL condition, true where the person may read the item whose id is in `column` (such as
   * `t.item_id`), for the component's own list queries: `where ${host.items.readableSql(...)}`.
   */
  readonly readableSql: (userId: string, column: string) => string
  /** An entry in the item's history (the audit log), as `as`. */
  readonly record: (
    as: Acting,
    itemId: string,
    action: string,
    details?: Readonly<Record<string, unknown>>,
  ) => Promise<void>
  /** Asks search to index these items again (their `index` answers changed). */
  readonly reindex: (itemIds: ReadonlyArray<string>) => Promise<void>
  /**
   * Its own live items of its type `type` whose title, in lowercase, is one of `titles` (at most
   * 100), whoever may see them: what an item type's `named` answers from. Show them only to
   * people `readable` lets see them.
   */
  readonly titled: (
    type: string,
    titles: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<{ readonly id: string; readonly title: string }>>
  /**
   * The ids among `itemIds` (at most 200) that every person who may read `itemId` may read too:
   * what a text posted in it, such as a summary in a channel, may draw on without showing anyone
   * what they could not read. Needs `content.read_all`.
   */
  readonly sharedWithReadersOf: (
    itemId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<string>>
  /**
   * Its own items among `itemIds` as core keeps them, deleted ones too (at most 1,000 per call):
   * the title, version and creator of each, for its own lists. Show them only to people its
   * `readableSql` or `readable` lets see them.
   */
  readonly details: (itemIds: ReadonlyArray<string>) => Promise<ReadonlyArray<ItemDetails>>
}

/** One of the component's own items as core keeps it. */
export interface ItemDetails extends ItemSummary {
  readonly restricted: boolean
  /** Starts at 1 and grows with every change (`items.update`). */
  readonly version: number
  readonly createdBy: string | null
  readonly createdAt: Date
  readonly updatedAt: Date
  /** In the bin: core's retention purges it, or a person restores it. */
  readonly deleted: boolean
}

/**
 * Rich text (the editor's JSON) as people may see it. A link or mention in it names an item by id
 * and title: show it only as `mask` gives it, and store it only as `store` gives it.
 */
export interface RichTextService {
  /**
   * The texts as `userId` may see them: a link or mention of something they may not read keeps
   * its place and loses its title.
   */
  readonly mask: (userId: string, texts: ReadonlyArray<unknown>) => Promise<ReadonlyArray<unknown>>
  /**
   * The text `as` wrote, cleaned and checked like a doc (refused with a `"ValidationError"`), with
   * the titles they could not see put back from `previous`, the stored text it replaces.
   */
  readonly store: (as: Acting, text: unknown, previous?: unknown) => Promise<unknown>
  /**
   * Markdown (at most 200,000 characters) with its `[[wikilinks]]` resolved for the person among
   * what they may read: `[[Doc title]]`, `[[Doc title#Heading]]`, `[[engineering/Doc title]]`,
   * `engineering#142` (a task, written plain), `[[@Name]]`, `[[~channel]]`. Ids written into it
   * that they may not see are dropped and the link stays
   * unresolved. The answer is lossless Markdown whose link comments carry the targets, or the text
   * itself when nothing resolved: what an answer to that person is stored as. Text that tasks,
   * comments, messages and docs get through these services resolves its links the same way.
   */
  readonly resolveLinks: (userId: string, markdown: string) => Promise<string>
}

/** A reference between items as a reader may see it. */
export interface ItemReference {
  readonly sourceId: string
  readonly targetId: string | null
  /** An outside thing's key, for links to outside things. */
  readonly targetKey: string | null
  readonly kind: string
}

export interface ReferencesService {
  /**
   * Sets the references of `kind` from one of its items to other items (an event scheduled for a
   * task, a doc or a thread), as `as`, who needs to edit the item and read each target it adds.
   * A target they cannot read is never removed. The targets show the item among their backlinks.
   */
  readonly set: (
    as: Acting,
    itemId: string,
    kind: "scheduled_for",
    targetIds: ReadonlyArray<string>,
  ) => Promise<void>
  /** References from `itemIds` to things the person may read, in one query. */
  readonly from: (
    userId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<ItemReference>>
  /** References to `itemIds` from things the person may read. */
  readonly to: (
    userId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<ReadonlyArray<ItemReference>>
  /**
   * References between items from or to any of `itemIds` (at most 5,000) whose both ends are live
   * and the person may read, once per source, target and kind, a page at a time: up to `limit`
   * (1 to 50,000, 10,000 when not given) by source, target and kind; pass `next` back as `after`
   * until it is `null`. For reading many links at once (every link of a few thousand items).
   * With `among`, only the links whose both ends are among `itemIds`: the links of a graph whose
   * nodes are known, read faster.
   */
  readonly page: (
    userId: string,
    query: {
      readonly itemIds: ReadonlyArray<string>
      readonly among?: boolean
      readonly after?: string | null
      readonly limit?: number
    },
  ) => Promise<ItemReferencePage>
}

/** One page of `references.page`. */
export interface ItemReferencePage {
  readonly references: ReadonlyArray<{
    readonly sourceId: string
    readonly targetId: string
    readonly kind: string
  }>
  /** What to pass as `after` for the next page; `null` after the last. */
  readonly next: string | null
}

export interface TagsService {
  /** Tags of the items the person may read, by item. */
  readonly of: (
    userId: string,
    itemIds: ReadonlyArray<string>,
  ) => Promise<Readonly<Record<string, ReadonlyArray<string>>>>
  /**
   * Live items the person may read carrying exactly one of `paths` (at most 100), most recently
   * changed first, at most `limit` (1 to 5,000): each item once per tag it carries.
   */
  readonly items: (
    userId: string,
    paths: ReadonlyArray<string>,
    limit: number,
  ) => Promise<ReadonlyArray<{ readonly itemId: string; readonly path: string }>>
}

export interface TaskSummary {
  readonly id: string
  /**
   * Its full name, such as `engineering#142`; `null` when the person may read the task but not see
   * its project, whose name may be confidential. Name it `#142` then.
   */
  readonly ref: string | null
  /** Its number in its project. */
  readonly number: number
  readonly title: string
  readonly projectId: string
  readonly boardId: string
  readonly columnId: string
  readonly done: boolean
  readonly priority: "none" | "low" | "medium" | "high" | "urgent"
  readonly dueAt: Date | null
  readonly assignees: ReadonlyArray<string>
  /** When it last changed. */
  readonly updatedAt: Date
}

/** Which tasks `tasks.list` answers: those matching every condition given. */
export interface TaskQuery {
  /** Assigned to this person. */
  readonly assignee?: string
  /** Only those not done. */
  readonly open?: boolean
  readonly projectId?: string
  readonly boardId?: string
  /** Changed in `[updatedFrom, updatedTo)`. */
  readonly updatedFrom?: Date
  readonly updatedTo?: Date
  /** 1 to 200; 50 when not given. */
  readonly limit?: number
}

/** How one task relates to another, as the task panel links them. */
export type TaskRelation = "blocks" | "relates" | "duplicates"

/**
 * Why a component changes something, shown in its history as the component's change. `text` is
 * its own words and may name an outside thing as `{link}`: each reader sees that thing's title
 * when they may, and "a linked item" otherwise. Only the key is kept with the change.
 */
export interface ComponentChangeReason {
  readonly text: LocalizedText
  /** One of its link providers (`contributes.links[].id`) and that provider's key. */
  readonly link?: { readonly id: string; readonly key: string }
}

export interface TaskChangeOptions {
  readonly reason?: ComponentChangeReason
}

/** A column of a board; `category` says what it means (`done` for finished work). */
export interface ColumnSummary {
  readonly id: string
  readonly name: string
  readonly category: "backlog" | "todo" | "in_progress" | "done" | "canceled"
  /** How many tasks it should hold at most; `null` without a limit. Over it is a warning only. */
  readonly wipLimit: number | null
  /** How many tasks it holds. */
  readonly taskCount: number
}

export interface TasksService {
  readonly get: (userId: string, taskId: string) => Promise<TaskSummary | null>
  /**
   * The tasks the person sees whose due date falls in `[from, to)` (at most a year), in one
   * project or in all; a calendar shows them beside its events.
   */
  readonly due: (
    userId: string,
    window: { readonly from: Date; readonly to: Date; readonly projectId?: string },
  ) => Promise<ReadonlyArray<TaskSummary>>
  /**
   * By its ref, such as `engineering#142` (any case; an old address of a project the person may see
   * leads there too).
   */
  readonly findByRef: (userId: string, ref: string) => Promise<TaskSummary | null>
  /**
   * The live tasks the person sees that match `query`, most recently changed first: theirs
   * (`{ assignee: userId, open: true }`), a board's, or a project's changed in a week.
   */
  readonly list: (userId: string, query: TaskQuery) => Promise<ReadonlyArray<TaskSummary>>
  /** A board's columns in their order, as the person sees the board; `null` when they cannot. */
  readonly columns: (
    userId: string,
    boardId: string,
  ) => Promise<ReadonlyArray<ColumnSummary> | null>
  readonly create: (
    as: Acting,
    input: {
      readonly boardId: string
      readonly title: string
      readonly markdown?: string
      readonly columnId?: string
      readonly assignees?: ReadonlyArray<string>
      readonly dueAt?: Date | null
    },
  ) => Promise<TaskSummary>
  readonly update: (
    as: Acting,
    taskId: string,
    patch: {
      readonly title?: string
      readonly markdown?: string
      readonly assignees?: ReadonlyArray<string>
      readonly dueAt?: Date | null
    },
    options?: TaskChangeOptions,
  ) => Promise<TaskSummary>
  readonly move: (
    as: Acting,
    taskId: string,
    columnId: string,
    options?: TaskChangeOptions,
  ) => Promise<TaskSummary>
  readonly comment: (
    as: Acting,
    taskId: string,
    markdown: string,
  ) => Promise<{ readonly id: string }>
  /**
   * Links `taskId` to another task, as `as`, who needs to edit `taskId` and read `targetId`. The
   * assistant may do it for a person (`person.assistant()`): a link widens no access.
   */
  readonly link: (as: Acting, taskId: string, targetId: string, kind: TaskRelation) => Promise<void>
}

/** A doc's content as a person may read it. */
export interface DocContent {
  readonly id: string
  readonly title: string
  /** Its content as Markdown; links to what they may not read keep their place, without title. */
  readonly markdown: string
  /** Its plain text. */
  readonly text: string
  /** Changes whenever its content does: `docs.edit` refuses an edit made from another one. */
  readonly contentHash: string
  /**
   * Who answers for its content: the person who last edited it, else its owner; `null` when
   * neither is known.
   */
  readonly author: string | null
}

/** Another doc that names a doc (its title or an alias) in plain text without linking it. */
export interface UnlinkedMention {
  /** The doc that names it. */
  readonly sourceId: string
  readonly sourceTitle: string
  /** Its project's slug; `null` in the space, or when the person may not see the project. */
  readonly projectSlug: string | null
  /** The name as written there. */
  readonly text: string
  /** The words around it. */
  readonly snippet: string
  /** Its unlinked occurrences there, at most 20 counted. */
  readonly count: number
  /** The person may edit the source, so may link it (`docs.linkMention`). */
  readonly canLink: boolean
}

export interface DocSummary {
  readonly id: string
  readonly title: string
  /** What it sits under: a project's space, a folder or a doc. */
  readonly parentId: string
  readonly projectId: string | null
}

export interface DocsService {
  readonly get: (userId: string, docId: string) => Promise<DocSummary | null>
  /**
   * A new doc under `parentId`: a project (its docs space), a folder or a doc. The same call keeps
   * working as the doc tree gains kinds of containers.
   */
  readonly create: (
    as: Acting,
    input: { readonly parentId: string; readonly title: string; readonly markdown?: string },
  ) => Promise<DocSummary>
  readonly rename: (as: Acting, docId: string, title: string) => Promise<DocSummary>
  /** Its content as the person may read it; `null` when they may not, or it is gone. */
  readonly content: (userId: string, docId: string) => Promise<DocContent | null>
  /**
   * Replaces its content with Markdown `as` wrote (links resolved for them, from the doc's place),
   * as the doc's history keeps an edit. With `baseContentHash`, an edit of a doc whose content
   * changed since fails with an error whose `_tag` is `"Conflict"`. It rewrites what people wrote,
   * so the assistant may not make it on its own: act as the person who accepted it.
   */
  readonly edit: (
    as: Acting,
    docId: string,
    input: { readonly markdown: string; readonly baseContentHash?: string },
  ) => Promise<DocSummary>
  /** A comment on the doc (Markdown, links resolved for `as`), on the passage `quote` if given. */
  readonly comment: (
    as: Acting,
    docId: string,
    input: { readonly markdown: string; readonly quote?: string },
  ) => Promise<{ readonly id: string }>
  /**
   * The paragraph holding `quote` in a doc the person may read; `null` when the doc does not hold
   * it, or holds it outside a paragraph with an id.
   */
  readonly paragraph: (userId: string, docId: string, quote: string) => Promise<DocParagraph | null>
  /**
   * Replaces the first `quote` with `replacement` inside that one paragraph, kept as a version in
   * the doc's history, while the paragraph is unchanged (`blockHash`); a change elsewhere in the
   * doc does not matter. Fails with `_tag: "Conflict"` once the paragraph changed or is gone. It
   * rewrites what people wrote: not the assistant's to do on its own.
   */
  readonly editParagraph: (
    as: Acting,
    docId: string,
    input: {
      readonly blockId: string
      readonly blockHash: string
      readonly quote: string
      readonly replacement: string
      /**
       * The comment on this doc that suggested the edit (from `docs.comment`): resolved once the
       * edit is made, so the suggestion shows as done where it sits in the doc.
       */
      readonly commentId?: string
    },
  ) => Promise<void>
  /**
   * Other docs the person may read that name this one in plain text without linking it, best
   * match first (at most 30), as the doc's side panel lists them; `null` when they may not read
   * the doc, or it is gone.
   */
  readonly unlinkedMentions: (
    userId: string,
    docId: string,
  ) => Promise<ReadonlyArray<UnlinkedMention> | null>
  /**
   * Turns the first unlinked mention of `docId` in `sourceId` into a `[[wikilink]]`, as the side
   * panel's Link does: `as` needs to read the doc and edit the source. Fails with
   * `_tag: "Conflict"` once the source no longer names it unlinked. It rewrites what people wrote:
   * not the assistant's to do on its own.
   */
  readonly linkMention: (as: Acting, docId: string, sourceId: string) => Promise<void>
}

/** The paragraph (heading, list item…) holding a passage, as `docs.paragraph` finds it. */
export interface DocParagraph {
  readonly blockId: string
  /** Changes whenever the paragraph does: `docs.editParagraph` refuses an edit from another. */
  readonly blockHash: string
  /** Its text as the person may read it. */
  readonly text: string
}

/** A chat message as `chat.recent` reads it. */
export interface RecentMessage {
  readonly id: string
  readonly authorId: string
  readonly authorName: string
  /** Its plain text. */
  readonly text: string
  readonly createdAt: Date
}

/** A chat message as a person may see it. */
export interface MessageSummary {
  readonly id: string
  readonly channelId: string
  /** The root of the thread it replies in; `null` for a message that is not a reply. */
  readonly threadRootId: string | null
}

export interface ChatService {
  /** A live message the person may read; `null` otherwise. */
  readonly get: (userId: string, messageId: string) => Promise<MessageSummary | null>
  readonly post: (
    as: Acting,
    channelId: string,
    markdown: string,
    options?: { readonly threadRootId?: string },
  ) => Promise<{ readonly messageId: string }>
  readonly edit: (as: Acting, messageId: string, markdown: string) => Promise<void>
  /**
   * The latest `limit` (1 to 100) messages with text of a channel the person may read, as the
   * channel shows them; with `threadRootId`, the thread's root and its latest replies instead.
   * `null` when they may not read it, or the thread is not in that channel.
   */
  readonly recent: (
    userId: string,
    channelId: string,
    limit: number,
    options?: { readonly threadRootId?: string },
  ) => Promise<ReadonlyArray<RecentMessage> | null>
}

export interface ProjectSummary {
  readonly id: string
  /** Its address, `/p/<slug>`, made from its name; it changes when the project is renamed. */
  readonly slug: string
  readonly name: string
  readonly archived: boolean
  /** Where its tasks go unless another board is named. */
  readonly defaultBoardId: string | null
}

export interface ProjectsService {
  readonly get: (userId: string, projectId: string) => Promise<ProjectSummary | null>
  readonly list: (userId: string) => Promise<ReadonlyArray<ProjectSummary>>
  /**
   * The project's channel (its first public channel) while the person may read the project and
   * that channel; `null` otherwise.
   */
  readonly channel: (userId: string, projectId: string) => Promise<string | null>
}

export interface FileSummary {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly size: number
  /** The item it is attached to. */
  readonly itemId: string | null
}

export interface FilesService {
  readonly get: (userId: string, fileId: string) => Promise<FileSummary | null>
}

/**
 * Stored consent that the component acts for a person where they are not present (its jobs). The
 * person sees and can revoke it; each `use` checks again that it stands and that the person is
 * active and meets the workspace's two-factor policy, and every call made with it is checked
 * against their rights at that moment.
 */
export interface ComponentDelegations {
  /** Stores a delegation from the signed-in person; returns its id. */
  readonly grant: (person: Person, purpose: string) => Promise<string>
  /** The person to act as, or a rejection when it was revoked or no longer holds. */
  readonly use: (delegationId: string) => Promise<Person>
  readonly revoke: (delegationId: string) => Promise<void>
  /** The delegations people gave it, revoked ones too, newest first. */
  readonly list: () => Promise<ReadonlyArray<DelegationSummary>>
  /**
   * Called on every instance after a person (or the component) revokes one of its delegations,
   * so it can drop what it kept for it. Missed while it was not running: compare with `list`.
   */
  readonly onRevoked: (
    handler: (revoked: {
      readonly delegationId: string
      readonly userId: string
    }) => void | Promise<void>,
  ) => void
}

export interface DelegationSummary {
  readonly id: string
  readonly userId: string
  readonly purpose: string
  readonly createdAt: Date
  readonly revokedAt: Date | null
}

// --- Sign-in providers ---------------------------------------------------------------------

export type AuthSettingValue = string | number | boolean | ReadonlyArray<string>
/** A provider's settings as the owner saved them, `secret` fields opened. */
export type AuthSettings = Readonly<Record<string, AuthSettingValue>>

/**
 * One setting the owner fills in on the sign-in page of the admin settings, drawn by the host.
 * `secret` values are stored sealed under the server secret and never shown again; `list` is a
 * list of lines. Changing any setting needs the owner's test sign-in before it signs anyone in.
 */
export interface AuthSettingField {
  readonly name: string
  readonly kind: "text" | "url" | "boolean" | "secret" | "list" | "number"
  readonly label: LocalizedText
  /** What to enter and where to find it. */
  readonly help?: LocalizedText
  readonly required?: boolean
}

/** Who the provider proved someone is. It never names an account here: core links it. */
export interface AuthIdentity {
  /** Changing it makes every identity new (a switch): the provider's base URL, issuer or tenant. */
  readonly issuer: string
  /** The provider's stable id for the person, never their address. */
  readonly subject: string
  readonly email: string | null
  /** The provider vouches that the person controls `email`. */
  readonly emailVerified: boolean
  readonly name: string | null
  /** When this sign-in passed a second factor; `null` for none or unknown. */
  readonly mfaAt: Date | null
  /**
   * The provider's own session behind this sign-in, handed back to `revalidate` and `endSession`.
   * The host seals it before core stores it, so a token may go here; put in whatever those two
   * need (such as the address it lives at), since the settings may have changed meanwhile.
   */
  readonly sessionRef: string | null
}

/** The browser's request a sign-in acts for. */
export interface AuthRequest {
  /** The browser's address, as the server resolved it (`TRUST_PROXY`). */
  readonly ip: string | null
  readonly userAgent: string | null
  /** `Sec-CH-UA-Platform` as the browser sent it, quotes included; `null` when it sent none. */
  readonly platform: string | null
  /**
   * A cookie the browser sent, by name; `undefined` when it sent none or more than one of that
   * name (another host of the parent domain can add one). The app's own are never given out.
   */
  readonly cookie: (name: string) => string | undefined
}

export type AuthSecondFactor = "totp" | "backup_code"

export type AuthStep =
  | { readonly kind: "proven"; readonly identity: AuthIdentity }
  /**
   * A second step is needed. `state` is what the provider needs to finish it (such as its
   * challenge cookie): the host keeps it sealed in a cookie of its own for 10 minutes and hands
   * it to `secondFactor`; the browser never sees it in the clear. `subject`, when the provider
   * knows whose password it was: the host then answers like a wrong password for someone it
   * would not sign in (no account here, deactivated), so a right password tells nobody anything.
   * Without it the host can go only by the address typed.
   */
  | {
      readonly kind: "second_factor"
      readonly methods: ReadonlyArray<AuthSecondFactor>
      readonly state: string
      readonly subject?: string
    }
  /** Wrong credentials, an unknown person or an expired challenge: always the same answer. */
  | { readonly kind: "invalid" }
  /** The provider's own limit refused the attempt; core counts no failure. */
  | { readonly kind: "limited"; readonly retryAfterSeconds: number }

/** A way to sign in, as the sign-in page draws it. */
export type AuthMethod =
  /** Mail and password in the app's form; `resetUrl` is where "forgot password" leads. */
  | { readonly kind: "credentials"; readonly resetUrl?: string }
  /** A button that sends the browser through `redirect`. */
  | { readonly kind: "redirect"; readonly label: LocalizedText }

export type AuthConfigured =
  /** The settings to store (normalised), and the issuer every link of theirs carries. */
  | { readonly settings: AuthSettings; readonly issuer: string }
  /** What is wrong, shown next to the field. */
  | { readonly problem: { readonly field: string; readonly message: string } }

/** One step of the owner's connection test. */
export interface AuthCheck {
  readonly name: LocalizedText
  readonly ok: boolean
  /** What happened and, when it failed, what to change. Never a secret. */
  readonly message: LocalizedText
}

export interface AuthRedirectStart {
  readonly settings: AuthSettings
  /** Where the provider sends the browser back to. */
  readonly redirectUri: string
  /** Random, single use, checked by core on the way back: pass it through unchanged. */
  readonly state: string
  readonly nonce: string
  /** PKCE S256 challenge; core keeps the verifier. */
  readonly codeChallenge: string
  /** Ask the person to sign in again even with a live session (reauthentication, tests). */
  readonly forceLogin: boolean
}

export interface AuthRedirectCallback {
  readonly settings: AuthSettings
  readonly redirectUri: string
  /** The callback's query; core has checked `state` already. */
  readonly query: URLSearchParams
  readonly nonce: string
  readonly codeVerifier: string
  /** For reauthentication: the sign-in must be newer than this. */
  readonly authenticatedAfter: Date | null
  readonly request: AuthRequest
}

/**
 * A sign-in provider (`contributes.signIn`, `phase: "boot"`), registered under the component's
 * id. Core does everything after the proof: linking the identity to a person, limits and lockout,
 * uniform refusals, sessions and its own cookie, the audit trail.
 *
 * Every call is time limited (20 seconds). A call that throws or passes the limit means the
 * provider is unavailable: sign-in answers 503 and existing sessions keep working until they
 * must be confirmed again. A refusal is a value (`invalid`, `wrong`, `revoked`), never a throw.
 * Thrown messages go to the server log: keep secrets and passwords out of them.
 */
export interface AuthProviderDefinition {
  readonly label: LocalizedText
  readonly fields: ReadonlyArray<AuthSettingField>
  /** Checks and normalises settings, without I/O. */
  readonly configure: (settings: AuthSettings) => Promise<AuthConfigured>
  /** How the sign-in page looks under `settings`; synchronous, without I/O. */
  readonly describe: (settings: AuthSettings) => {
    readonly methods: ReadonlyArray<AuthMethod>
    readonly secondFactor: ReadonlyArray<AuthSecondFactor>
  }
  /** The provider says per sign-in whether a second factor was used (`mfaAt`). */
  readonly reportsMfa: boolean
  /**
   * For sessions that can end at the provider without the app hearing of it: core asks
   * `revalidate` this often in the background, and refuses a session it could not confirm for
   * this long.
   */
  readonly revalidateEverySeconds?: number
  readonly signIn?: (
    credentials: { readonly email: string; readonly password: string },
    settings: AuthSettings,
    request: AuthRequest,
  ) => Promise<AuthStep>
  readonly secondFactor?: (
    input: {
      readonly method: AuthSecondFactor
      readonly code: string
      readonly trustDevice: boolean
      /** The `state` of the `second_factor` step this browser got. */
      readonly state: string
    },
    settings: AuthSettings,
    request: AuthRequest,
  ) => Promise<AuthStep>
  readonly redirect?: {
    /**
     * The identity comes from a session the browser already held (a cookie of a site under the
     * same parent domain, say), which any host of that domain could have set: the person then
     * sees whom they continue as and confirms before a session begins.
     */
    readonly confirmSignIn?: boolean
    readonly authorizationUrl: (start: AuthRedirectStart) => Promise<string>
    /** The identity, or `null` when the provider refused or the answer does not check out. */
    readonly callback: (callback: AuthRedirectCallback) => Promise<AuthIdentity | null>
  }
  /**
   * Checks the person again before a sensitive action. `email` is their address in the app.
   * Answer `ok` only for a proven `subject`. `needs_password`: only a password confirms;
   * `needs_code`: the password needs its second-step code with it to prove whose it is;
   * `unavailable`: they have no such factor.
   */
  readonly reauthenticate?: (
    person: { readonly subject: string; readonly email: string },
    proof: { readonly password?: string; readonly code?: string },
    settings: AuthSettings,
  ) => Promise<"ok" | "wrong" | "needs_password" | "needs_code" | "unavailable">
  /**
   * Ends the provider's session behind a session that ended in the app. Best effort. `settings`
   * are those it signs people in with now, or `null` once it no longer is the active provider.
   */
  readonly endSession?: (sessionRef: string, settings: AuthSettings | null) => Promise<void>
  /**
   * Where the browser goes after the person signs out here, to end their session at the provider
   * as well (OpenID Connect's end-session page); `null` for nowhere. Asked only for a sign-out of
   * the active provider's session in this browser, after it ended here and after `endSession`.
   * `returnTo` is the app's sign-in page, where the provider may send the browser back.
   */
  readonly signOutUrl?: (
    sessionRef: string,
    settings: AuthSettings,
    returnTo: string,
  ) => Promise<string | null>
  /** Whether the provider's session still holds. */
  readonly revalidate?: (sessionRef: string, settings: AuthSettings) => Promise<"valid" | "revoked">
  /** Everyone the provider knows, for the dry run before a switch. */
  readonly listSubjects?: (settings: AuthSettings) => Promise<
    ReadonlyArray<{
      readonly subject: string
      readonly email: string | null
      readonly emailVerified: boolean
    }>
  >
  /** The owner's connection test: each step tried, and what to change where one failed. */
  readonly checkConnection?: (settings: AuthSettings) => Promise<ReadonlyArray<AuthCheck>>
}

export interface AuthFetchResponse {
  readonly status: number
  readonly headers: Headers
  readonly body: string
  /** Whether it came from a private or loopback address (allowed by `AUTH_ALLOW_PRIVATE_URLS`). */
  readonly private: boolean
}

/**
 * Why `host.auth.fetch` could not get an answer: `invalid_url`, `unresolved`, `link_local`,
 * `private` (a private address while `AUTH_ALLOW_PRIVATE_URLS` is off, or asked `publicOnly`),
 * `plain_http` (`http:` to a public address), `redirect` (never followed), `too_large`, `timeout`
 * or `network`.
 */
export interface AuthFetchError extends Error {
  readonly code:
    | "invalid_url"
    | "unresolved"
    | "link_local"
    | "private"
    | "plain_http"
    | "redirect"
    | "too_large"
    | "timeout"
    | "network"
}

export interface ComponentAuth {
  /** Registers the component's sign-in provider, in `register`, once. */
  readonly provider: (definition: AuthProviderDefinition) => void
  /**
   * A request to a URL the owner configured, through the client every provider uses: the address
   * is checked once and pinned, redirects are refused, an answer is limited to 10 seconds and
   * 1 MiB. Private addresses need `AUTH_ALLOW_PRIVATE_URLS=true`; link-local ones never pass.
   * `publicOnly` refuses them even so: for an address a server on the open network named (an
   * issuer's endpoints, when the issuer's own answer was not `private`).
   * Rejects with an `AuthFetchError`; an HTTP error status is an answer, not a rejection.
   */
  readonly fetch: (
    url: string,
    init?: {
      readonly method?: "GET" | "POST"
      readonly headers?: Readonly<Record<string, string>>
      readonly body?: string
      readonly publicOnly?: boolean
    },
  ) => Promise<AuthFetchResponse>
}

/** An operator command: `audit component <id> <name> [args…]`. */
export interface ComponentCli {
  readonly command: (
    name: string,
    run: (
      args: ReadonlyArray<string>,
      io: { readonly print: (line: string) => void },
    ) => Promise<void>,
  ) => void
}

export interface ServerHost {
  readonly id: string
  readonly version: string
  /** Public origin of the app. */
  readonly url: string
  readonly log: ComponentLogger
  readonly db: ComponentDatabase
  /**
   * One transaction for its own SQL and core services: `tx.query` runs in its schema, `tx.tasks`
   * and the others run core's commands (with their authorization, audit entries and events) in
   * core's schema, so a table of its own named like one of core's is never mixed up.
   */
  readonly transaction: <A>(run: (tx: ComponentTransaction) => Promise<A>) => Promise<A>
  readonly secrets: ComponentSecrets
  readonly settings: ComponentSettings
  readonly links: ComponentLinks
  readonly people: ComponentPeople
  readonly http: ComponentHttp
  readonly jobs: ComponentJobs
  readonly events: ComponentEvents
  readonly notifications: ComponentNotifications
  readonly realtime: ComponentRealtime
  readonly search: ComponentSearch
  readonly trail: ComponentTrail
  readonly net: ComponentNet
  readonly services: ComponentServices
  readonly hooks: ComponentHooks
  readonly items: ItemsService
  readonly richText: RichTextService
  readonly references: ReferencesService
  readonly tags: TagsService
  readonly tasks: TasksService
  readonly docs: DocsService
  readonly chat: ChatService
  readonly projects: ProjectsService
  readonly files: FilesService
  /** The component itself: may only create and change items of its own types. */
  readonly self: Acting
  readonly delegations: ComponentDelegations
  readonly cli: ComponentCli
  /** Sign-in providers: only for a `boot` component that declares `contributes.signIn`. */
  readonly auth: ComponentAuth
  /**
   * Adds demo data when a workspace is seeded with demo content, acting as the workspace's owner.
   * Runs only while the component is enabled.
   */
  readonly seed: (run: (owner: Person) => Promise<void>) => void
}

/** Core services and its own SQL on one connection: see `ServerHost.transaction`. */
export interface ComponentTransaction extends ComponentQueries {
  readonly items: Omit<ItemsService, "define" | "readableSql" | "titled">
  readonly references: Pick<ReferencesService, "set">
  readonly tasks: TasksService
  readonly docs: DocsService
  readonly chat: ChatService
  readonly emit: ComponentEvents["emit"]
}

export interface ComponentServer {
  /**
   * Registers handlers: routes, hooks, jobs, events, item types, services. No I/O: the host's
   * other calls reject until `activate`. Runs for every enabled component before any activates.
   */
  readonly register?: (host: ServerHost) => void
  /**
   * Starts work; may use required services and still register. The returned function runs when
   * the component is disabled, updated or the server stops, and must end that work.
   */
  readonly activate?: (host: ServerHost) => Promise<(() => Promise<void>) | void>
}

/** Types a component's server module; returns it unchanged. */
export const defineComponent = (server: ComponentServer): ComponentServer => server
