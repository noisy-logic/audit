/**
 * Core's session cookie and the browser binding behind it.
 *
 * The cookie holds a random token; the session row stores only its SHA-256. Over HTTPS the name has
 * the `__Host-` prefix, so no other host of the parent domain can set or shadow it (a browser
 * refuses a `__Host-` cookie with a `Domain`). Over plain HTTP (localhost) it has a name of its
 * own; should a sibling still send a cookie of the same name, every value is tried and only one
 * naming a live session counts.
 *
 * The binding carries over what better-auth-scjwt's `dynamic` mode gave the built-in provider's
 * cookie: keyed digests of the client network (24 bits of IPv4, 48 of IPv6) and of the user agent,
 * stored with the session. A request matching both is accepted; one where exactly one changed is
 * accepted and the session re-bound to it; one where both changed is refused, and the session
 * stays for its own browser. `Sec-CH-UA-Platform` is not part of it: browsers send it on fetches
 * but not on WebSocket upgrades or downloads, and the HTTP layer drops it (`sessionHeaders`).
 */
import { createHmac } from "node:crypto"
import { generateToken, sha256Hex } from "../shared/tokens.ts"

/** Set by the HTTP layer from the socket or the trusted proxy; anything a client sent is dropped. */
export const CLIENT_IP_HEADER = "x-audit-client-ip"

/**
 * The browser's `Sec-CH-UA-Platform`, set by the HTTP layer, which drops the original: only
 * provider components read it (for a server that binds sessions to it), nothing binds to it here.
 */
export const CLIENT_PLATFORM_HEADER = "x-audit-client-platform"

const secure = (url: URL) => url.protocol === "https:"

export const sessionCookieName = (url: URL): string =>
  secure(url) ? "__Host-audit_session" : "audit_session"

/** The pre-login cookie a redirect's state is bound to. */
export const flowCookieName = (url: URL): string =>
  secure(url) ? "__Host-audit_flow" : "audit_flow"

/**
 * The pre-login cookie a pending second step is kept in, sealed: the provider's state and the
 * account whose password was right.
 */
export const stepCookieName = (url: URL): string =>
  secure(url) ? "__Host-audit_auth_step" : "audit_auth_step"

/** The pre-login cookie an identity waits in until the person confirms they continue as it. */
export const continueCookieName = (url: URL): string =>
  secure(url) ? "__Host-audit_continue" : "audit_continue"

/** At most this many cookies of one name are tried, so a flood of them costs nothing. */
const MAX_CANDIDATES = 4

/** Every value of cookie `name` in the request, in order. */
export const cookieValues = (headers: Headers, name: string): ReadonlyArray<string> => {
  const header = headers.get("cookie")
  if (header === null) return []
  const values: Array<string> = []
  for (const part of header.split(";")) {
    const index = part.indexOf("=")
    if (index === -1 || part.slice(0, index).trim() !== name) continue
    const value = part.slice(index + 1).trim()
    if (value !== "") values.push(value)
    if (values.length === MAX_CANDIDATES) break
  }
  return values
}

/** `Set-Cookie` for a core cookie; `maxAgeSeconds` 0 deletes it. */
export const serializeCookie = (
  url: URL,
  name: string,
  value: string,
  maxAgeSeconds: number,
): string =>
  [
    `${name}=${value}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure(url) ? ["Secure"] : []),
  ].join("; ")

/** A new session token and the hash the row keeps. */
export const newToken = (): { readonly token: string; readonly hash: string } => {
  const token = generateToken()
  return { token, hash: sha256Hex(token) }
}

export interface Binding {
  readonly boundIp: string
  readonly boundUa: string
}

const DOMAIN = "audit/session-binding/v1\0"

const digest = (secret: string, name: string, value: string) =>
  createHmac("sha256", secret).update(`${DOMAIN}${name}\0${value}`).digest("hex").slice(0, 32)

const ipv4Network = (ip: string): string | null => {
  const parts = ip.split(".")
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) < 256)) {
    return null
  }
  return `${parts.slice(0, 3).join(".")}.0/24`
}

/** The first 48 bits of an IPv6 address as three hextets; null when it is not one. */
const ipv6Network = (ip: string): string | null => {
  const halves = ip.toLowerCase().split("::")
  if (halves.length > 2) return null
  const head = halves[0] === "" || halves[0] === undefined ? [] : halves[0].split(":")
  const tail = halves.length === 2 && halves[1] !== "" ? (halves[1] ?? "").split(":") : []
  const fill = 8 - head.length - tail.length
  if ((halves.length === 1 && fill !== 0) || (halves.length === 2 && fill < 1)) return null
  const hextets = [...head, ...Array.from({ length: fill }, () => "0"), ...tail]
  if (!hextets.every((hextet) => /^[0-9a-f]{1,4}$/.test(hextet))) return null
  return `${hextets
    .slice(0, 3)
    .map((hextet) => Number.parseInt(hextet, 16).toString(16))
    .join(":")}::/48`
}

/** The client's network: an IPv4-mapped IPv6 address counts as its IPv4 one. */
export const clientNetwork = (ip: string | null): string => {
  if (ip === null || ip === "") return ""
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1]
  return ipv4Network(mapped ?? ip) ?? ipv6Network(ip) ?? ip
}

export const bindingOf = (secret: string, headers: Headers): Binding => ({
  boundIp: digest(secret, "ip", clientNetwork(headers.get(CLIENT_IP_HEADER))),
  boundUa: digest(secret, "ua", headers.get("user-agent") ?? ""),
})

export type BindingAssessment = "match" | "rebind" | "reject"

/** better-auth-scjwt's `dynamic` rule: one signal may change at a time, not both. */
export const assessBinding = (stored: Binding, current: Binding): BindingAssessment => {
  const ipChanged = stored.boundIp !== current.boundIp
  const uaChanged = stored.boundUa !== current.boundUa
  if (!ipChanged && !uaChanged) return "match"
  return ipChanged && uaChanged ? "reject" : "rebind"
}
