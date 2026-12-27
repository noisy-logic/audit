/**
 * Requests to GitHub: github.com and Enterprise Server hosts, REST and GraphQL, with conditional
 * requests, rate limits and back-off. A credential's bucket is what GitHub counts its limits on
 * (an installation, a person, the app), one limit per resource: REST, GraphQL points, search.
 * Once GitHub says a bucket's resource is spent, requests counting against it are refused here
 * until its reset time, without reaching GitHub; a secondary limit holds back the whole bucket.
 */
import type { ComponentNet } from "@audit/component-sdk/server"
import type { Transport } from "./options.ts"

export const DOTCOM = "github.com"

export interface Endpoints {
  readonly web: string
  readonly api: string
  readonly graphql: string
}

/** github.com has its API on its own host; Enterprise Server below `/api`. */
export const endpoints = (host: string): Endpoints =>
  host === DOTCOM
    ? {
        web: "https://github.com",
        api: "https://api.github.com",
        graphql: "https://api.github.com/graphql",
      }
    : {
        web: `https://${host}`,
        api: `https://${host}/api/v3`,
        graphql: `https://${host}/api/graphql`,
      }

/**
 * Whether an address GitHub gave (a redirect, the next page) is on the host's own API: same
 * scheme, host and port, below the API's base. Anything else is not followed.
 */
export const withinApi = (url: string, host: string): boolean => {
  const api = endpoints(host).api
  return url.startsWith(`${api}/`) && new URL(url).origin === new URL(api).origin
}

/** The host of a request's address: `api.github.com` belongs to github.com. */
const hostOf = (url: string) => {
  const name = new URL(url).hostname
  return name === "api.github.com" ? DOTCOM : name
}

export const isHostName = (value: string): boolean =>
  value.length <= 253 &&
  /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)

/**
 * The real network. github.com is a fixed public host. An Enterprise host is resolved and
 * checked as public (unless the operator listed it as private), then dialled at the address that
 * was checked, so a name that changes its answer cannot send the request inside the network.
 */
export const networkTransport =
  (net: ComponentNet, privateHosts: ReadonlySet<string>): Transport =>
  async (host, url, init) => {
    if (host === DOTCOM || privateHosts.has(host))
      return fetch(url, { ...init, redirect: "manual" })
    const [address] = await net.resolvePublic(host)
    const target = new URL(url)
    target.hostname = address!.includes(":") ? `[${address}]` : address!
    const headers = new Headers(init.headers)
    headers.set("host", host)
    return fetch(target, {
      ...init,
      headers,
      tls: { serverName: host },
      proxy: "",
      redirect: "manual",
    } as RequestInit)
  }

export type Credential =
  | { readonly kind: "bearer"; readonly token: string; readonly bucket: string }
  | {
      readonly kind: "basic"
      readonly user: string
      readonly password: string
      readonly bucket: string
    }
  | null

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/** The bucket is spent; nothing is sent before `retryAt`. */
export class RateLimited extends GitHubError {
  constructor(readonly retryAt: number) {
    super(429, `GitHub's rate limit is reached until ${new Date(retryAt).toISOString()}`)
  }
}

export interface Reply {
  readonly status: number
  readonly body: unknown
  readonly etag: string | null
  readonly location: string | null
  readonly link: string | null
}

/** What GitHub counts a request against, as its `x-ratelimit-resource` header names it. */
export type Resource = "core" | "graphql" | "search"

export interface RequestOptions {
  readonly credential: Credential
  /** The limits the request counts against; REST's by default. */
  readonly resources?: ReadonlyArray<Resource>
  readonly method?: "GET" | "POST" | "DELETE" | "PATCH"
  readonly json?: unknown
  /** A form body (the OAuth endpoints). */
  readonly form?: Readonly<Record<string, string>>
  /** Sends `If-None-Match`; a 304 answer costs nothing against the limit. */
  readonly etag?: string | null
  /** Follows redirects within the host's API (renamed repositories); off to see where things moved. */
  readonly follow?: boolean
  readonly signal?: AbortSignal
  /** The largest answer read; a longer one is cut off and fails. */
  readonly maxBytes?: number
}

const MAX_REDIRECTS = 3
/** GitHub's answers the component asks for are far smaller: a page of 100 repositories, a batch of cards. */
const MAX_BYTES = 8 * 1024 * 1024

/** The answer's text, refused past `cap` bytes without reading further. */
const readCapped = async (response: Response, cap: number): Promise<string> => {
  const tooLarge = () => new GitHubError(response.status, "GitHub's answer is too large")
  if (Number(response.headers.get("content-length") ?? 0) > cap) {
    await response.body?.cancel()
    throw tooLarge()
  }
  if (response.body === null) return ""
  const chunks: Array<Uint8Array> = []
  let size = 0
  // Leaving the loop early cancels the rest of the body.
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > cap) throw tooLarge()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

/** A secondary limit without `retry-after` waits at least this long (GitHub's advice). */
const SECONDARY_WAIT_MS = 60_000

export class GitHubClient {
  private readonly blocked = new Map<string, number>()

  constructor(
    private readonly transport: Transport,
    private readonly requestMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** When a request counting against `resources` may be sent again, if one is spent now. */
  private blockedUntil(bucket: string, resources: ReadonlyArray<string>): number | null {
    let latest: number | null = null
    for (const key of [bucket, ...resources.map((resource) => `${bucket} ${resource}`)]) {
      const until = this.blocked.get(key)
      if (until === undefined) continue
      if (until <= this.now()) this.blocked.delete(key)
      else latest = Math.max(latest ?? 0, until)
    }
    return latest
  }

  private block(key: string, until: number) {
    this.blocked.set(key, Math.max(this.blocked.get(key) ?? 0, until))
  }

  async request(url: string, options: RequestOptions): Promise<Reply> {
    const bucket = options.credential?.bucket
    if (bucket !== undefined) {
      const until = this.blockedUntil(bucket, options.resources ?? ["core"])
      if (until !== null) throw new RateLimited(until)
    }
    let address = url
    for (let hop = 0; ; hop++) {
      const reply = await this.once(address, options)
      const follow = options.follow ?? true
      if (
        follow &&
        [301, 302, 307, 308].includes(reply.status) &&
        reply.location !== null &&
        hop < MAX_REDIRECTS
      ) {
        const next = new URL(reply.location, address).href
        if (!withinApi(next, hostOf(address))) return reply
        address = next
        continue
      }
      return reply
    }
  }

  private async once(url: string, options: RequestOptions): Promise<Reply> {
    const headers = new Headers({
      accept: options.form === undefined ? "application/vnd.github+json" : "application/json",
      "user-agent": "audit-github-component",
      "x-github-api-version": "2022-11-28",
    })
    const credential = options.credential
    if (credential?.kind === "bearer") headers.set("authorization", `Bearer ${credential.token}`)
    if (credential?.kind === "basic") {
      headers.set("authorization", `Basic ${btoa(`${credential.user}:${credential.password}`)}`)
    }
    if (options.etag) headers.set("if-none-match", options.etag)
    let body: string | undefined
    if (options.json !== undefined) {
      headers.set("content-type", "application/json")
      body = JSON.stringify(options.json)
    } else if (options.form !== undefined) {
      headers.set("content-type", "application/x-www-form-urlencoded")
      body = new URLSearchParams(options.form).toString()
    }
    const signals = [AbortSignal.timeout(this.requestMs)]
    if (options.signal !== undefined) signals.push(options.signal)
    const response = await this.transport(hostOf(url), url, {
      method: options.method ?? "GET",
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.any(signals),
    })
    const text = await readCapped(response, options.maxBytes ?? MAX_BYTES)
    let parsed: unknown = null
    if (text !== "") {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
    }
    // A secondary limit is a 403 or 429 whose message says so, often without `retry-after`.
    const secondary =
      (response.status === 403 || response.status === 429) &&
      /secondary rate limit/i.test(String((parsed as { message?: unknown } | null)?.message ?? ""))
    this.noteLimits(credential?.bucket, options.resources ?? ["core"], response, secondary)
    if (response.status === 401) throw new GitHubError(401, "GitHub refused the credential")
    if (response.status >= 500)
      throw new GitHubError(response.status, `GitHub answered ${response.status}`)
    return {
      status: response.status,
      body: parsed,
      etag: response.headers.get("etag"),
      location: response.headers.get("location"),
      link: response.headers.get("link"),
    }
  }

  /**
   * Records a spent resource of the bucket (or, for a secondary limit, the whole bucket); throws
   * for a refusal that is a rate limit.
   */
  private noteLimits(
    bucket: string | undefined,
    resources: ReadonlyArray<Resource>,
    response: Response,
    secondary: boolean,
  ) {
    const remaining = response.headers.get("x-ratelimit-remaining")
    const reset = Number(response.headers.get("x-ratelimit-reset"))
    const retryAfter = Number(response.headers.get("retry-after"))
    const resource = response.headers.get("x-ratelimit-resource") ?? resources[0] ?? "core"
    const refused = response.status === 403 || response.status === 429
    let until: number | null = null
    let key = bucket
    if (refused && Number.isFinite(retryAfter) && retryAfter > 0) {
      until = this.now() + retryAfter * 1000
    } else if (remaining === "0" && Number.isFinite(reset) && reset > 0) {
      until = Math.max(reset * 1000, this.now() + 1000)
      key = bucket === undefined ? undefined : `${bucket} ${resource}`
    } else if (response.status === 429 || secondary) {
      until = this.now() + SECONDARY_WAIT_MS
    }
    if (until === null) return
    if (key !== undefined) this.block(key, until)
    if (refused) throw new RateLimited(until)
  }

  async graphql<A>(
    host: string,
    credential: Credential,
    query: string,
    variables: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    /** A search counts against the search limit too. */
    resources: ReadonlyArray<Resource> = ["graphql"],
  ): Promise<{ readonly data: A | null; readonly errors: ReadonlyArray<GraphQLError> }> {
    const reply = await this.request(endpoints(host).graphql, {
      credential,
      method: "POST",
      json: { query, variables },
      resources,
      ...(signal === undefined ? {} : { signal }),
    })
    if (reply.status !== 200)
      throw new GitHubError(reply.status, `GraphQL answered ${reply.status}`)
    const body = (reply.body ?? {}) as { data?: A | null; errors?: ReadonlyArray<GraphQLError> }
    const errors = body.errors ?? []
    if (errors.some((error) => error.type === "RATE_LIMITED")) {
      // A spent limit answers 200 with its reset in the headers, recorded already; without
      // them, it is a secondary limit and the whole bucket waits a minute.
      if (credential === null) throw new RateLimited(this.now() + SECONDARY_WAIT_MS)
      let until = this.blockedUntil(credential.bucket, resources)
      if (until === null) {
        until = this.now() + SECONDARY_WAIT_MS
        this.block(credential.bucket, until)
      }
      throw new RateLimited(until)
    }
    return { data: body.data ?? null, errors }
  }
}

export interface GraphQLError {
  readonly type?: string
  readonly path?: ReadonlyArray<string | number>
  readonly message: string
}

/** The next page of a paginated answer, from its `Link` header, if it is on the host's API. */
export const nextPage = (link: string | null, host: string): string | null => {
  if (link === null) return null
  for (const part of link.split(",")) {
    const match = /<([^>]+)>;\s*rel="next"/.exec(part)
    if (match !== null) return withinApi(match[1]!, host) ? match[1]! : null
  }
  return null
}
