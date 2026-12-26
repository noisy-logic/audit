/**
 * The handler table `mountApi` takes: one function per endpoint of an API (`AuditApi`, or a
 * built-in feature's own), typed from the contract, so a missing, extra or mistyped handler is a
 * compile error.
 */
import type { AuditApi } from "@audit/contracts/api"
import type { Effect } from "effect"
import type { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api"

type ApiGroups<Api> = Api extends HttpApi.HttpApi<infer _Id, infer Groups> ? Groups : never

export type GroupId<Api = typeof AuditApi> = HttpApiGroup.Identifier<ApiGroups<Api>>

type GroupEndpoints<G extends GroupId<Api>, Api> = HttpApiGroup.Endpoints<
  HttpApiGroup.WithIdentifier<ApiGroups<Api>, G>
>

/** The decoded request: `params`, `query` and `payload`, each present when the endpoint has one. */
export type EndpointRequest<E> = Omit<HttpApiEndpoint.Request<E>, "request" | "endpoint" | "group">

export type EndpointHandler<E extends HttpApiEndpoint.Constraint, R> = (
  request: EndpointRequest<E>,
) => Effect.Effect<
  HttpApiEndpoint.Success<E>["Type"],
  HttpApiEndpoint.Error<E>["Type"] | HttpApiEndpoint.MiddlewareError<E>,
  R | HttpApiEndpoint.MiddlewareProvides<E>
>

export type GroupHandlers<G extends GroupId<Api>, R, Api = typeof AuditApi> = {
  readonly [Id in HttpApiEndpoint.Identifier<GroupEndpoints<G, Api>>]: EndpointHandler<
    HttpApiEndpoint.WithIdentifier<GroupEndpoints<G, Api>, Id>,
    R
  >
}

export type ApiHandlers<R, Api = typeof AuditApi> = {
  readonly [G in GroupId<Api>]: GroupHandlers<G, R, Api>
}

/** An API and its handlers, as `mountApi` serves them. */
export interface MountedApi<out R> {
  readonly api: HttpApi.Constraint
  readonly handlers: object
  /** Only for its type: the services the handlers need. */
  readonly requires: ReadonlyArray<R>
}

/** Pairs an API with its handlers, checked against it, for `mountApi`. */
export const mountedApi = <Api extends HttpApi.Constraint, R>(
  api: Api,
  handlers: ApiHandlers<R, Api>,
): MountedApi<R> => ({ api, handlers, requires: [] })
