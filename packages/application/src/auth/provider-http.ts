/**
 * Requests to the URLs an owner configured for a sign-in provider (an issuer, a token endpoint, a
 * company sign-in API). Each request connects to an address checked once and pinned, follows no
 * redirect, and has a time and size limit. Private addresses need the server setting
 * `AUTH_ALLOW_PRIVATE_URLS`; link-local ones are always refused.
 *
 * A failure carries why, for the owner's connection test only: a sign-in that fails on it says
 * only that the provider could not be reached, so nobody else can probe the network through it.
 */
import { Context, Data, type Effect } from "effect"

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

/**
 * - `invalid_url`: not an `http(s)` address.
 * - `unresolved`: the name has no address, or the name server did not answer in time.
 * - `link_local`: it resolves to a link-local (cloud metadata) address, always refused.
 * - `private`: a private or loopback address while `AUTH_ALLOW_PRIVATE_URLS` is off.
 * - `plain_http`: `http://` to a public address.
 * - `redirect`: the answer was a redirect, which is never followed.
 * - `too_large`: the answer passed the size limit.
 * - `timeout`: no full answer within the time limit.
 * - `network`: the connection failed (refused, reset, TLS).
 */
export type UnreachableReason =
  | "invalid_url"
  | "unresolved"
  | "link_local"
  | "private"
  | "plain_http"
  | "redirect"
  | "too_large"
  | "timeout"
  | "network"

export class ProviderUnreachable extends Data.TaggedError("ProviderUnreachable")<{
  readonly reason: UnreachableReason
}> {}

export interface ProviderHttpShape {
  readonly fetch: (
    url: string,
    request?: ProviderHttpRequest,
  ) => Effect.Effect<ProviderHttpResponse, ProviderUnreachable>
}

export class ProviderHttp extends Context.Service<ProviderHttp, ProviderHttpShape>()(
  "@audit/application/ProviderHttp",
) {}
