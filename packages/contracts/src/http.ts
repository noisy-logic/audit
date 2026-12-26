import { HttpApiMiddleware } from "effect/http-api"
import { RpcMiddleware } from "effect/rpc"
import { CurrentActor } from "@audit/domain/actor"
import {
  AuthUnavailable as DomainAuthUnavailable,
  Unauthorized as DomainUnauthorized,
} from "@audit/domain/errors"
import { Schema } from "effect"
import { AuthUnavailable, Unauthorized } from "./errors.ts"

/**
 * Resolves core's session cookie into the `CurrentActor` for every protected endpoint. 401: no
 * valid session; 503: the session cannot be confirmed right now (the provider is down, or the
 * server is in recovery mode), and the client keeps it.
 */
export class Authentication extends HttpApiMiddleware.Service<
  Authentication,
  { provides: CurrentActor }
>()("@audit/contracts/Authentication", { error: [Unauthorized, AuthUnavailable] }) {}

/** Resolves the session cookie sent with the `/rpc` WebSocket upgrade into the `CurrentActor`. */
export class RpcAuthentication extends RpcMiddleware.Service<
  RpcAuthentication,
  { provides: CurrentActor }
>()("@audit/contracts/RpcAuthentication", {
  error: Schema.Union([DomainUnauthorized, DomainAuthUnavailable]),
}) {}
