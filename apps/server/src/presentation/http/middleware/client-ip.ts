import { CLIENT_IP_HEADER, CLIENT_PLATFORM_HEADER } from "@audit/application/auth/cookies"
import type { MiddlewareHandler } from "hono"
import type { AppEnv } from "../env.ts"

/**
 * The client is the entry `hops` places from the right of X-Forwarded-For: each trusted proxy
 * appends the peer it received from, so anything further left is client-controlled.
 */
export const clientIpFromForwarded = (forwardedFor: string, hops: number): string | undefined => {
  const entries = forwardedFor.split(",").map((entry) => entry.trim())
  const index = entries.length - hops
  if (index < 0) return undefined
  const ip = entries[index]
  return ip === undefined || ip === "" ? undefined : ip
}

/**
 * Resolves the client address for sessions, sign-in limits and the trail. The socket address comes
 * from `server.requestIP()` on the request Bun handed to `fetch`: Bun resolves the socket only for
 * that object, never for a rebuilt `new Request(...)`.
 */
export const clientIp =
  (options: {
    readonly trustProxy: boolean
    readonly trustProxyHops: number
  }): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const forwardedFor = options.trustProxy ? c.req.header("x-forwarded-for") : undefined
    const forwarded =
      forwardedFor === undefined
        ? undefined
        : clientIpFromForwarded(forwardedFor, options.trustProxyHops)
    c.set("clientIp", forwarded ?? c.env.server.requestIP(c.req.raw)?.address)
    await next()
  }

/**
 * The headers a session is resolved from, for every HTTP route and socket upgrade, and that the
 * built-in provider's own cookie is checked against. A session is bound to the client network and
 * the user agent (better-auth-scjwt also reads `Sec-CH-UA-Platform`), so all of them must see the
 * same signals for one browser:
 *
 * - the client address is the resolved one, replacing whatever the client sent;
 * - `Sec-CH-UA-Platform` is dropped, because browsers send it on fetches but not on WebSocket
 *   upgrades, service worker requests or downloads. The user agent names the platform anyway.
 *   Its value moves to a header of the app's own (`CLIENT_PLATFORM_HEADER`), which nothing binds
 *   to: a provider component asking a better-auth-scjwt server for this browser must send it.
 */
export const sessionHeaders = (source: Headers, ip: string | undefined): Headers => {
  const headers = new Headers(source)
  const platform = headers.get("sec-ch-ua-platform")
  headers.delete(CLIENT_IP_HEADER)
  headers.delete(CLIENT_PLATFORM_HEADER)
  headers.delete("sec-ch-ua-platform")
  if (ip !== undefined) headers.set(CLIENT_IP_HEADER, ip)
  if (platform !== null) headers.set(CLIENT_PLATFORM_HEADER, platform)
  return headers
}
