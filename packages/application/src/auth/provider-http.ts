/**
 * Requests to the URLs an owner configured for a sign-in provider (an issuer, a token endpoint, a
 * company sign-in API). Each request connects to an address checked once and pinned, follows no
 * redirect, and has a time and size limit. Private addresses need the server setting
 * `AUTH_ALLOW_PRIVATE_URLS`; link-local ones are always refused. Failures say only that the provider
 * could not be reached, so a test sign-in cannot probe the network.
 */
import type { AuthUnavailable } from "@audit/domain/errors"
import { Context, type Effect } from "effect"

export interface ProviderHttpRequest {
  readonly method?: "GET" | "POST"
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

export interface ProviderHttpResponse {
  readonly status: number
  readonly headers: Headers
  readonly body: string
}

export interface ProviderHttpShape {
  readonly fetch: (
    url: string,
    request?: ProviderHttpRequest,
  ) => Effect.Effect<ProviderHttpResponse, AuthUnavailable>
}

export class ProviderHttp extends Context.Service<ProviderHttp, ProviderHttpShape>()(
  "@audit/application/ProviderHttp",
) {}
