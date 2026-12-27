import { AuditApi } from "@audit/contracts/api"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { reportServerReachable } from "./connection.ts"
import { errorKind } from "./errors.ts"
import { notePosition } from "./realtime/position.ts"

/** Client for the `/api` HTTP surface, typed from the shared `AuditApi` definition. */
const makeClient = (headers?: Readonly<Record<string, string>>) =>
  HttpApiClient.make(AuditApi, {
    baseUrl: window.location.origin,
    ...(headers === undefined
      ? {}
      : {
          transformClient: (client: HttpClient.HttpClient) =>
            HttpClient.mapRequest(client, HttpClientRequest.setHeaders(headers)),
        }),
  })

export type ApiClient = Effect.Success<ReturnType<typeof makeClient>>

/**
 * Effect's default `Fetch` is `globalThis.fetch` as first seen by any Effect HTTP client in the
 * process, cached for good. Reading it at call time instead keeps the client on the page's current
 * `fetch`, whichever code touched Effect's client first (in tests: other packages' suites).
 */
// The cast only drops Bun's `fetch.preconnect`, which the type carries and Effect never calls.
// Each response's realtime position is noted for the realtime connection (`realtime-position.ts`).
const currentFetch = ((input, init) =>
  globalThis.fetch(input, init).then((response) => {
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
 * Runs one API call and resolves with its value. Typed errors reject with `ApiError`, keeping
 * their `_tag` so callers (TanStack Query, forms) can branch on them.
 */
export const callApi = <A>(
  call: (client: ApiClient) => Effect.Effect<A, unknown>,
  /** Aborts the request (a query's signal: a newer search replaces it). */
  signal?: AbortSignal,
  /** Extra request headers, such as a `Reauth-Proof` (`withProof`). */
  headers?: Readonly<Record<string, string>>,
): Promise<A> =>
  Effect.runPromise(
    makeClient(headers).pipe(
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
