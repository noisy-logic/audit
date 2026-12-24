import type { MiddlewareHandler } from "hono"
import type { AppEnv } from "../env.ts"

/** The app's own policy, before components add to it. */
const CSP_DIRECTIVES: ReadonlyArray<readonly [string, string]> = [
  ["default-src", "'self'"],
  ["script-src", "'self'"],
  ["style-src", "'self' 'unsafe-inline'"],
  ["img-src", "'self' data: blob:"],
  ["connect-src", "'self'"],
  ["font-src", "'self'"],
  ["frame-ancestors", "'none'"],
  ["base-uri", "'self'"],
  ["form-action", "'self'"],
]

/** Directives a component may add origins to; `script-src` never. */
const EXTENSIBLE: Record<string, true> = {
  "connect-src": true,
  "img-src": true,
  "media-src": true,
  "frame-src": true,
}

/** Origins a component may add: `https:` or `wss:`, a `*.` subdomain wildcard at most. */
const COMPONENT_SOURCE =
  /^(https|wss):\/\/(\*\.[a-z0-9-]+(\.[a-z0-9-]+)+|[a-z0-9-]+(\.[a-z0-9-]+)*)(:\d{1,5})?$/

const BASE_FEATURES: ReadonlyArray<readonly [string, string]> = [
  ["camera", "()"],
  ["microphone", "()"],
  ["geolocation", "()"],
  ["payment", "()"],
]

/** Browser features a component's pages may be allowed. */
const COMPONENT_FEATURES: Record<string, true> = {
  camera: true,
  microphone: true,
  "display-capture": true,
}

const SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
}

const HSTS = "max-age=31536000; includeSubDomains"

/** What the running components add: CSP sources per directive and Permissions-Policy features. */
export interface HeaderAdditions {
  readonly csp: Readonly<Record<string, ReadonlyArray<string>>>
  readonly permissionsPolicy: ReadonlyArray<string>
}

export interface SecurityHeadersOptions {
  /** The public URL; HSTS is only sent when it is `https://`. */
  readonly url: URL
  /** `HSTS=false` turns HSTS off, for proxies that set it or subdomains that must stay on HTTP. */
  readonly hsts: boolean
  /** The current additions of the running components; read on every response. */
  readonly additions?: () => HeaderAdditions
}

/**
 * The Content-Security-Policy with the components' sources. Only `https:`/`wss:` origins are
 * taken, without a wildcard for every host, and only for the directives a component may extend:
 * a manifest is checked when installed, and this is the last line should one slip through.
 */
export const contentSecurityPolicy = (additions: HeaderAdditions["csp"]): string => {
  const directives = new Map<string, string>(CSP_DIRECTIVES)
  for (const [directive, sources] of Object.entries(additions)) {
    if (EXTENSIBLE[directive] !== true) continue
    const accepted = sources.filter((source) => COMPONENT_SOURCE.test(source))
    if (accepted.length === 0) continue
    directives.set(directive, [directives.get(directive) ?? "'self'", ...accepted].join(" "))
  }
  return [...directives].map(([name, value]) => `${name} ${value}`).join("; ")
}

/** The Permissions-Policy: everything off, except features a component's pages need here. */
export const permissionsPolicy = (features: ReadonlyArray<string>): string => {
  const policy = new Map<string, string>(BASE_FEATURES)
  for (const feature of features) {
    if (COMPONENT_FEATURES[feature] === true) policy.set(feature, "(self)")
  }
  return [...policy].map(([name, value]) => `${name}=${value}`).join(", ")
}

/**
 * Stamps every response, rejections from later middleware included: the security headers a route
 * did not set itself (HSTS too when the public URL is HTTPS), the request id, and `no-store` on API
 * responses without their own caching.
 */
export const securityHeaders = (options: SecurityHeadersOptions): MiddlewareHandler<AppEnv> => {
  const fixed =
    options.hsts && options.url.protocol === "https:"
      ? { ...SECURITY_HEADERS, "strict-transport-security": HSTS }
      : SECURITY_HEADERS
  const none: HeaderAdditions = { csp: {}, permissionsPolicy: [] }
  // Rebuilt only when the running components change.
  let seen: HeaderAdditions | undefined
  let policies: Record<string, string> = {}
  return async (c, next) => {
    await next()
    const additions = options.additions?.() ?? none
    if (additions !== seen) {
      seen = additions
      policies = {
        "content-security-policy": contentSecurityPolicy(additions.csp),
        "permissions-policy": permissionsPolicy(additions.permissionsPolicy),
      }
    }
    const headers = c.res.headers
    for (const [name, value] of Object.entries({ ...fixed, ...policies })) {
      if (!headers.has(name)) headers.set(name, value)
    }
    headers.set("x-request-id", c.var.requestId)
    if (c.req.path.startsWith("/api/") && !headers.has("cache-control")) {
      headers.set("cache-control", "no-store")
    }
  }
}
