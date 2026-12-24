/**
 * The server side of a component. The package's server bundle default-exports
 * `defineServer({ activate })`; the app calls `activate` with the host when the component is
 * enabled or the server starts. The API is promises and plain data, so a component depends on
 * neither the app's libraries nor their versions.
 */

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
  /** Commits when `run` resolves, rolls back when it rejects. */
  readonly transaction: <A>(run: (tx: ComponentQueries) => Promise<A>) => Promise<A>
}

/** Values sealed under the server secret; `audit rotate-secret` re-seals them. */
export interface ComponentSecrets {
  readonly get: (name: string) => Promise<string | null>
  readonly set: (name: string, value: string) => Promise<void>
  readonly delete: (name: string) => Promise<void>
}

export type ComponentUserRole = "owner" | "admin" | "member" | "guest"

export interface ComponentUser {
  readonly id: string
  readonly name: string
  readonly email: string
  readonly role: ComponentUserRole
  readonly locale: string
}

/** A member found by `users.search`, as the viewer may see them. */
export interface ComponentUserMatch extends Omit<ComponentUser, "email"> {
  /** `null` unless the viewer may see it in the app: admins and the owner, or their own. */
  readonly email: string | null
}

export interface ComponentUsers {
  /**
   * `null` for someone who is not an active member. It includes the email for the component's own
   * use; do not show it to anyone who cannot see it in the app (see `users.search`).
   */
  readonly get: (userId: string) => Promise<ComponentUser | null>
  /** Whether the person may do `action` (such as `doc.read`) on an entity. */
  readonly can: (userId: string, action: string, entityId: string) => Promise<boolean>
  /**
   * Active members as the app's member directory shows them to `viewerId`: every active member to
   * any active member, guests included, with emails only where the viewer may see them (admins and
   * the owner see all, others only their own; elsewhere `email` is `null`). Matches `query`
   * (ignoring case; empty matches everyone) in names and in the emails the viewer may see, those
   * starting with it first, then by name; at most `limit` (1 to 50). An unknown or deactivated
   * viewer gets an empty list.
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
   * Serves `/hooks/<id><path>` to anyone, without a session or an origin check. The handler must
   * verify the caller, for example by a signature.
   */
  readonly hook: (
    method: ComponentMethod,
    path: string,
    handler: (request: ComponentRequest) => Promise<Response>,
    options?: ComponentRouteOptions,
  ) => void
}

/** What a job run gets besides its data. */
export interface ComponentJobContext {
  /**
   * Aborted when the run passes its time limit or the component stops. Stop the work then: until
   * the handler settles the component's job slot stays taken (up to 4 minutes past the limit),
   * so no other job of the component, nor a retry of this one, runs beside it.
   */
  readonly signal: AbortSignal
}

export interface ComponentJobHandlerOptions {
  /**
   * How long one run may take before it fails and is retried, in milliseconds: 2 minutes by
   * default, at most 10 minutes. A component runs one job at a time.
   */
  readonly timeLimitMs?: number
}

export interface ComponentJobOptions {
  readonly startAfter?: Date
  /** At most one job per key waiting to run. */
  readonly singletonKey?: string
}

/**
 * Jobs run at least once, not exactly once: a job whose run fails, takes longer than its time
 * limit, or is cut short by a restart runs again, so handlers must be safe to repeat. A failed job
 * is retried up to 5 times, waiting about 30 seconds and doubling (at most 10 minutes) between
 * tries; after that it is dropped. A component runs one job at a time; other components' jobs are
 * not held up by it. While the component is disabled, enqueued jobs wait for it (and run once it
 * is enabled again) and scheduled runs are skipped.
 */
export interface ComponentJobs {
  /** Runs jobs called `name`. A rejection marks the job failed and it is retried. */
  readonly handle: (
    name: string,
    handler: (data: unknown, context: ComponentJobContext) => Promise<void>,
    options?: ComponentJobHandlerOptions,
  ) => void
  /** `data` must be JSON. */
  readonly enqueue: (name: string, data: unknown, options?: ComponentJobOptions) => Promise<void>
  /** Enqueues `name` on a cron schedule (UTC) while the component is enabled. */
  readonly schedule: (name: string, cron: string, data?: unknown) => Promise<void>
}

export interface ComponentEvent {
  /** The app's event name, such as `TaskChanged`. */
  readonly type: string
  readonly entityId: string | null
  readonly projectId: string | null
  readonly actorId: string | null
  readonly data: Readonly<Record<string, unknown>>
}

export interface ComponentEvents {
  /**
   * Called after a change is committed. Delivery is best effort: an event published while the server
   * stops is lost, so periodic work must not rely on it alone.
   */
  readonly on: (type: string, handler: (event: ComponentEvent) => Promise<void>) => void
}

export interface ComponentNotification {
  readonly userId: string
  readonly title: string
  readonly body?: string
  /** Page path below `/x/<id>` the notification opens. */
  readonly path: string
  /** Notifications with the same key within five minutes fold into one. */
  readonly groupKey?: string
}

export interface ComponentNotifications {
  /** Delivers to the inbox, push and email, by the person's own settings and quiet hours. */
  readonly send: (notification: ComponentNotification) => Promise<void>
}

export interface ComponentRealtime {
  /** Tells one person's open tabs that `topic` changed. Send ids, never private content. */
  readonly publish: (userId: string, topic: string, data?: unknown) => Promise<void>
}

export interface ComponentSearchHit {
  readonly id: string
  readonly title: string
  /** Plain text. */
  readonly snippet: string
  readonly path: string
  readonly updatedAt: Date
}

export interface ComponentSearch {
  /** Results for one person; return only what they may see. Slow providers are cut off. */
  readonly provide: (
    search: (input: {
      readonly userId: string
      readonly text: string
      readonly limit: number
    }) => Promise<ReadonlyArray<ComponentSearchHit>>,
  ) => void
}

export interface ComponentTrail {
  /** Writes an audit log entry as `component.<id>.<action>`. `userId` is who did it, if anyone. */
  readonly record: (entry: {
    readonly action: string
    readonly userId: string | null
    readonly details: Readonly<Record<string, unknown>>
  }) => Promise<void>
}

export interface ComponentNet {
  /**
   * The public addresses of a host name a person typed, so a member cannot make the server reach
   * its own network. Connect to a returned address, not to the name again. Rejects with a
   * `ComponentNetError`:
   * - `code: "unresolved"`: the name has no address, or the lookup failed (a resolver outage
   *   among others). Worth retrying later.
   * - `code: "not_public"`: the name is `localhost`, or any address is private, loopback or
   *   link-local. Retrying will not help until the name points elsewhere.
   */
  readonly resolvePublic: (hostname: string) => Promise<ReadonlyArray<string>>
}

/** What `host.net.resolvePublic` rejects with. */
export interface ComponentNetError extends Error {
  readonly code: "unresolved" | "not_public"
}

export interface ServerHost {
  readonly id: string
  readonly version: string
  /** Public origin of the app. */
  readonly url: string
  readonly log: ComponentLogger
  readonly db: ComponentDatabase
  readonly secrets: ComponentSecrets
  readonly users: ComponentUsers
  readonly http: ComponentHttp
  readonly jobs: ComponentJobs
  readonly events: ComponentEvents
  readonly notifications: ComponentNotifications
  readonly realtime: ComponentRealtime
  readonly search: ComponentSearch
  readonly trail: ComponentTrail
  readonly net: ComponentNet
}

export interface ComponentServer {
  /**
   * Registers routes, jobs and handlers, and may start background work. The returned function runs
   * when the component is disabled, updated or the server stops, and must end that work.
   */
  readonly activate: (host: ServerHost) => Promise<(() => Promise<void>) | void>
}

/** Types a component's server module; returns it unchanged. */
export const defineServer = (server: ComponentServer): ComponentServer => server
