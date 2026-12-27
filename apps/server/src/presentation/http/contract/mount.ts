/**
 * Serves an API (`AuditApi`, a built-in feature's) through Hono: one route per endpoint, each running
 * authentication, decoding and its handler as one effect on the server runtime.
 */
import {
  RequestIdempotencyKey,
  requestIdempotencyKey,
  RequestMeta,
} from "@audit/application/request"
import { makeRightsCache, RightsCache } from "@audit/application/authz"
import { IDEMPOTENCY_KEY_HEADER, IDEMPOTENCY_KEY_PATTERN } from "@audit/contracts/idempotency"
import { CurrentActor } from "@audit/domain/actor"
import { Effect, type ManagedRuntime } from "effect"
import type { HttpApi } from "effect/http-api"
import type { Hono } from "hono"
import { CurrentSession, type Sessions } from "@audit/application/identity/sessions"
import type { AppEnv } from "../env.ts"
import { runResponse } from "../run.ts"
import { sessionHeaders } from "../middleware/client-ip.ts"
import { authenticate, requestMeta } from "./authenticate.ts"
import { HttpExchange } from "./exchange.ts"
import {
  makeErrorEncoder,
  makeRequestDecoder,
  makeSuccessEncoder,
  RequestRejected,
} from "./codec.ts"
import type { MountedApi } from "./handlers.ts"
import { routeTable } from "./route-table.ts"

type AnyHandler<R> = (request: object) => Effect.Effect<unknown, unknown, R>

export const mountApi = <R>(
  app: Hono<AppEnv>,
  runtime: ManagedRuntime.ManagedRuntime<R | Sessions, unknown>,
  { api, handlers }: MountedApi<R | HttpExchange | CurrentSession>,
): void => {
  for (const row of routeTable(api as HttpApi.Top)) {
    const groupHandlers = (handlers as unknown as Record<string, Record<string, AnyHandler<R>>>)[
      row.group.identifier
    ]
    const handler = groupHandlers?.[row.endpoint.identifier]
    if (handler === undefined) {
      throw new Error(`No handler for ${row.group.identifier}.${row.endpoint.identifier}`)
    }
    const decode = makeRequestDecoder(row)
    const encodeSuccess = makeSuccessEncoder(row)
    const encodeError = makeErrorEncoder(row)
    const span = `http ${row.method} ${row.path}`

    app.on(row.method, row.path, async (c) => {
      const headers = sessionHeaders(c.req.raw.headers, c.var.clientIp)
      const cookies: Array<string> = []
      const exchange = HttpExchange.of({
        headers,
        setCookies: (values) => {
          cookies.push(...values)
        },
      })
      const response = await runResponse(
        runtime,
        c,
        span,
        Effect.gen(function* () {
          const session = row.needsAuth
            ? yield* authenticate(row.group.identifier, headers)
            : undefined
          if (session !== undefined) c.set("signedIn", true)
          const request = yield* decode(c)
          // Writes may carry an Idempotency-Key; the first command the handler runs claims it.
          const key = row.method === "GET" ? undefined : c.req.header(IDEMPOTENCY_KEY_HEADER)
          if (key !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(key)) {
            return new Response(null, { status: 400 })
          }
          const run = handler(request).pipe(
            Effect.provideService(RequestMeta, requestMeta(c)),
            Effect.provideService(HttpExchange, exchange),
            key === undefined
              ? (effect) => effect
              : Effect.provideService(RequestIdempotencyKey, requestIdempotencyKey(key)),
          )
          const value = yield* session === undefined
            ? run
            : run.pipe(
                Effect.provideService(CurrentActor, session.actor),
                Effect.provideService(CurrentSession, {
                  id: session.sessionId,
                  scope: session.scope,
                  twoFactorRequired: session.twoFactorRequired,
                }),
              )
          return yield* encodeSuccess(value)
        }).pipe(
          Effect.catch((error) =>
            error instanceof RequestRejected ? Effect.succeed(error.response) : encodeError(error),
          ),
          // One rights resolution per request, shared by the session check and every permission
          // check. Long-lived RPC streams get none: they recheck after access changes.
          Effect.provideServiceEffect(RightsCache, Effect.sync(makeRightsCache)),
        ),
      )
      for (const cookie of cookies) response.headers.append("set-cookie", cookie)
      return response
    })
  }
}
