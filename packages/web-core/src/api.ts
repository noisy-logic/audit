import { AuditApi } from "@audit/contracts/api"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { type HttpApi, HttpApiClient, type HttpApiGroup } from "effect/http-api"
import { reportServerReachable } from "./connection.ts"
import { errorKind } from "./errors.ts"
import { notePosition } from "./realtime/position.ts"
import { takePreloaded } from "./preload.ts"
import { sendRequest } from "./writes.ts"

/** A client for one API under `/api`: core's `AuditApi` or a built-in feature's own. */
const makeClient = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
  headers?: Readonly<Record<string, string>>,
) =>
  HttpApiClient.make(api, {
    baseUrl: window.location.origin,
    ...(headers === undefined
      ? {}
      : {
          transformClient: (client: HttpClient.HttpClient) =>
            HttpClient.mapRequest(client, HttpClientRequest.setHeaders(headers)),
        }),
  })

export type ClientOf<Api> =
  Api extends HttpApi.HttpApi<infer Id, infer Groups>
    ? Effect.Success<ReturnType<typeof makeClient<Id, Groups>>>
    : never

export type ApiClient = ClientOf<typeof AuditApi>

/**
 * Effect's default `Fetch` is `globalThis.fetch` as first seen by any Effect HTTP client in the
 * process, cached for good. Reading it at call time instead keeps the client on the page's current
 * `fetch`, whichever code touched Effect's client first (in tests: other packages' suites).
 */
// The cast only drops Bun's `fetch.preconnect`, which the type carries and Effect never calls.
// Each response's realtime position is noted for the realtime connection (`realtime-position.ts`).
// A read the page's boot script already started is answered with its response (`preload.ts`).
// Writes go through `sendRequest`, so one the page closes on is not lost without a word.
const currentFetch = ((input, init) =>
  (takePreloaded(input, init) ?? sendRequest(globalThis.fetch, input, init)).then((response) => {
    notePosition(response.headers.get("x-realtime-position"))
    return response
  })) as typeof globalThis.fetch

const fetchLayer = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.Fetch, currentFetch)),
)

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
 * Runs calls to one API. Each resolves with its value; typed errors reject with `ApiError`, keeping
 * their `_tag` so callers (TanStack Query, forms) can branch on them.
 *
 * The client without extra headers is built on first use and kept: building one walks every endpoint
 * of the contract, which costs more than the request it serves. It still sends through
 * `currentFetch`, so it follows the page's current `fetch`.
 */
export const apiCaller = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups>,
) => {
  type Client = ClientOf<HttpApi.HttpApi<Id, Groups>>
  let kept: Client | undefined
  const clientFor = (headers: Readonly<Record<string, string>> | undefined) => {
    if (headers === undefined && kept !== undefined) return Effect.succeed(kept)
    // The APIs' only middleware (the session check) asks nothing of the client beyond fetch.
    const made = makeClient(api, headers) as Effect.Effect<Client, never, HttpClient.HttpClient>
    if (headers !== undefined) return made
    return Effect.map(made, (client) => {
      kept = client
      return client
    })
  }
  return <A>(
    call: (client: Client) => Effect.Effect<A, unknown>,
    /** Aborts the request (a query's signal: a newer search replaces it). */
    signal?: AbortSignal,
    /** Extra request headers, such as a `Reauth-Proof` (`withProof`). */
    headers?: Readonly<Record<string, string>>,
  ): Promise<A> =>
    Effect.runPromise(
      clientFor(headers).pipe(
        Effect.flatMap(call),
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
}

/** Calls core's API (`AuditApi`). */
export const callApi = apiCaller(AuditApi)
