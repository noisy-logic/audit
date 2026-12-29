import type { AuditApi } from "@audit/contracts/api"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApi, HttpApiClient, type HttpApiGroup } from "effect/http-api"
import { reportServerReachable } from "./connection.ts"
import { errorKind } from "./errors.ts"
import { notePosition, trackAnswer } from "./realtime/position.ts"
import { takePreloaded } from "./preload.ts"
import { sendRequest } from "./writes.ts"

type CoreGroups = typeof AuditApi extends HttpApi.HttpApi<string, infer Groups> ? Groups : never
type GroupId = HttpApiGroup.Identifier<CoreGroups>

/** The typed client of core's API (`AuditApi`): one object per group, one method per endpoint. */
export type ApiClient = HttpApiClient.Client<CoreGroups>

/**
 * Where each group of `AuditApi` is defined, loaded when one of its endpoints is first called.
 * Defining the whole contract with its schemas, and building a client for all of it, cost a page
 * more than its first requests; now it pays only for the groups it calls. The type keeps this list
 * equal to `AuditApi`'s groups, each with its own definition.
 */
const GROUPS: {
  readonly [Id in GroupId]: () => Promise<HttpApiGroup.WithIdentifier<CoreGroups, Id>>
} = {
  auth: () => import("@audit/contracts/auth/api").then((module) => module.AuthApi),
  authSession: () => import("@audit/contracts/auth/api").then((module) => module.AuthSessionApi),
  authAdmin: () => import("@audit/contracts/auth/api").then((module) => module.AuthAdminApi),
  identityLinks: () =>
    import("@audit/contracts/auth/api").then((module) => module.IdentityLinksApi),
  setup: () => import("@audit/contracts/identity/api").then((module) => module.SetupApi),
  join: () => import("@audit/contracts/identity/api").then((module) => module.JoinApi),
  me: () => import("@audit/contracts/identity/api").then((module) => module.MeApi),
  workspace: () => import("@audit/contracts/identity/api").then((module) => module.WorkspaceApi),
  members: () => import("@audit/contracts/identity/api").then((module) => module.MembersApi),
  invites: () => import("@audit/contracts/identity/api").then((module) => module.InvitesApi),
  teams: () => import("@audit/contracts/identity/api").then((module) => module.TeamsApi),
  roles: () => import("@audit/contracts/roles/api").then((module) => module.RolesApi),
  trail: () => import("@audit/contracts/trail/api").then((module) => module.TrailApi),
  projects: () => import("@audit/contracts/projects/api").then((module) => module.ProjectsApi),
  boards: () => import("@audit/contracts/projects/api").then((module) => module.BoardsApi),
  tasks: () => import("@audit/contracts/tasks/api").then((module) => module.TasksApi),
  docs: () => import("@audit/contracts/docs/api").then((module) => module.DocsApi),
  folders: () => import("@audit/contracts/docs/api").then((module) => module.FoldersApi),
  entities: () => import("@audit/contracts/search/api").then((module) => module.EntitiesApi),
  notifications: () =>
    import("@audit/contracts/notifications/api").then((module) => module.NotificationsApi),
  chatUnread: () =>
    import("@audit/contracts/notifications/api").then((module) => module.ChatUnreadApi),
  chat: () => import("@audit/contracts/chat/api").then((module) => module.ChatApi),
  admin: () => import("@audit/contracts/admin/api").then((module) => module.AdminApi),
  signup: () => import("@audit/contracts/admin/api").then((module) => module.SignupApi),
  people: () => import("@audit/contracts/people/api").then((module) => module.PeopleApi),
  search: () => import("@audit/contracts/search/api").then((module) => module.SearchApi),
  tags: () => import("@audit/contracts/tags/api").then((module) => module.TagsApi),
  components: () =>
    import("@audit/contracts/components/api").then((module) => module.ComponentsApi),
  componentsAdmin: () =>
    import("@audit/contracts/components/api").then((module) => module.ComponentsAdminApi),
  delegationsAdmin: () =>
    import("@audit/contracts/components/api").then((module) => module.DelegationsAdminApi),
  componentSettings: () =>
    import("@audit/contracts/components/api").then((module) => module.ComponentSettingsApi),
  links: () => import("@audit/contracts/components/api").then((module) => module.LinksApi),
}

/**
 * Effect's default `Fetch` is `globalThis.fetch` as first seen by any Effect HTTP client in the
 * process, cached for good. Reading it at call time instead keeps the client on the page's current
 * `fetch`, whichever code touched Effect's client first (in tests: other packages' suites).
 */
// The cast only drops Bun's `fetch.preconnect`, which the type carries and Effect never calls.
// Each response's realtime position is noted for the realtime connection (`realtime-position.ts`).
// A read the page's boot script already started is answered with its response (`preload.ts`).
// Writes go through `sendRequest`, so one the page closes on is not lost without a word.
const currentFetch = ((input, init) => {
  const answer = (takePreloaded(input, init) ?? sendRequest(globalThis.fetch, input, init)).then(
    (response) => {
      notePosition(response.headers.get("x-realtime-position"))
      return response
    },
  )
  trackAnswer(answer)
  return answer
}) as typeof globalThis.fetch

const fetchLayer = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, currentFetch)),
)

/** One endpoint's method, as Effect's client builds it. */
type EndpointMethod = (...args: Array<unknown>) => Effect.Effect<unknown>

/**
 * The method of one endpoint, with extra request headers when given. Effect builds a client one
 * endpoint at a time (its paths, its schemas' codecs): a page pays only for the few it calls, not
 * for every endpoint of their groups.
 */
const buildEndpoint = (
  group: HttpApiGroup.Constraint,
  endpoint: string,
  headers: Readonly<Record<string, string>> | undefined,
) =>
  Effect.flatMap(HttpClient.HttpClient, (httpClient) =>
    HttpApiClient.endpoint(HttpApi.make("audit").add(group), {
      group: group.identifier as never,
      endpoint: endpoint as never,
      baseUrl: window.location.origin,
      httpClient:
        headers === undefined
          ? httpClient
          : HttpClient.mapRequest(httpClient, HttpClientRequest.setHeaders(headers)),
    }),
  ).pipe(
    // The groups' only middleware (the session check) asks nothing of the client beyond fetch.
    Effect.provide(fetchLayer),
  ) as unknown as Effect.Effect<EndpointMethod>

/** The groups whose definitions are here. */
const loaded = new Map<GroupId, HttpApiGroup.Constraint>()
/** Each endpoint's method without extra headers, built on its first call and kept. */
const built = new Map<string, EndpointMethod>()

/**
 * The method of an endpoint. Once its group is here nothing in it waits, so the request leaves
 * within the call: a page closed right after a click still sends the write (`writes.ts`).
 */
const endpointMethod = (
  id: GroupId,
  endpoint: string,
  headers: Readonly<Record<string, string>> | undefined,
): Effect.Effect<EndpointMethod> => {
  const key = `${id}.${endpoint}`
  const kept = headers === undefined ? built.get(key) : undefined
  if (kept !== undefined) return Effect.succeed(kept)
  const here = loaded.get(id)
  const load: () => Promise<HttpApiGroup.Constraint> = GROUPS[id]
  const group =
    here === undefined
      ? Effect.map(Effect.promise(load), (arrived) => {
          loaded.set(id, arrived)
          return arrived
        })
      : Effect.succeed(here)
  return Effect.map(
    Effect.flatMap(group, (definition) => buildEndpoint(definition, endpoint, headers)),
    (method) => {
      if (headers === undefined) built.set(key, method)
      return method
    },
  )
}

/**
 * The client a call is given: each endpoint loads its group's definition and client first, so the
 * call site reads like Effect's own client and keeps its types.
 */
const clientWith = (headers: Readonly<Record<string, string>> | undefined): ApiClient =>
  new Proxy(
    {},
    {
      get: (_client, id) =>
        new Proxy(
          {},
          {
            get:
              (_group, endpoint) =>
              (...args: Array<unknown>) =>
                Effect.flatMap(
                  endpointMethod(id as GroupId, endpoint as string, headers),
                  (method) => method(...args),
                ),
          },
        ),
    },
  ) as ApiClient

const plainClient = clientWith(undefined)

/** Promise-shaped failure. `_tag` is the typed domain error tag, or the transport error tag. */
export class ApiError extends Error {
  readonly _tag: string
  readonly detail: unknown

  constructor(tag: string, detail: unknown) {
    super(tag)
    this._tag = tag
    this.detail = detail
    this.name = "ApiError"
  }
}

const tagOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string"
    ? error._tag
    : "UnknownError"

/**
 * Runs one call to core's API. It resolves with its value; typed errors reject with `ApiError`,
 * keeping their `_tag` so callers (TanStack Query, forms) can branch on them.
 */
export const callApi = <A>(
  call: (client: ApiClient) => Effect.Effect<A, unknown>,
  /** Aborts the request (a query's signal: a newer search replaces it). */
  signal?: AbortSignal,
  /** Extra request headers, such as a `Reauth-Proof` (`withProof`). */
  headers?: Readonly<Record<string, string>>,
): Promise<A> =>
  Effect.runPromise(
    call(headers === undefined ? plainClient : clientWith(headers)).pipe(
      Effect.provide(fetchLayer),
      Effect.scoped,
      Effect.match({
        onSuccess: (value) => ({ ok: true as const, value }),
        onFailure: (error) => ({ ok: false as const, error }),
      }),
    ),
    signal === undefined ? undefined : { signal },
  ).then((result) => {
    if (result.ok) {
      reportServerReachable(true)
      return result.value
    }
    const error = new ApiError(tagOf(result.error), result.error)
    // Any answer, even an error status, means the server is there.
    reportServerReachable(errorKind(error) !== "network")
    throw error
  })
