/**
 * Provider checks for the admin console: base URL policy and the connection test, both under the
 * server's outbound endpoint policy.
 */
import { AiProviderGateway } from "@audit/application/ai/ports"
import { AiEndpointPolicy } from "./policy.ts"
import { Effect, Layer } from "effect"
import { HttpClient } from "effect/http/HttpClient"
import { testConnection } from "./connection.ts"
import { guardedHttp, validateBaseUrl } from "./provider.ts"

export const aiProviderGatewayLayer = Layer.effect(
  AiProviderGateway,
  Effect.gen(function* () {
    const policy = yield* AiEndpointPolicy
    const http = yield* HttpClient
    return AiProviderGateway.of({
      testConnection: (provider) =>
        testConnection(provider).pipe(Effect.provideService(HttpClient, guardedHttp(http, policy))),
      validateBaseUrl: (raw) => validateBaseUrl(raw, policy),
    })
  }),
)
