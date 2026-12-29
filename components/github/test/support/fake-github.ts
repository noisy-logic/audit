/**
 * A fake GitHub for the tests, in two shapes: github.com (the API on `api.github.com`) and
 * GitHub Enterprise Server (the API below `/api/v3`, GraphQL at `/api/graphql`). It implements
 * what the component uses: the app manifest conversion, app JWTs (checked against the key it
 * issued), installation and user tokens with single-use refresh tokens and PKCE, the REST and
 * GraphQL calls, conditional requests (304), rate limits spent per request (REST, GraphQL points,
 * search) and answered as GitHub does once spent, renamed repositories and transferred
 * issues (redirects), private repositories seen per user, webhooks signed with the app's secret,
 * the delivery log and redelivery.
 *
 * The browser steps (the manifest form, the authorize and install pages) are methods: the test
 * plays the browser.
 */
import type { Transport } from "../../src/options.ts"
import {
  createHash,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify,
} from "node:crypto"

export interface FakeUser {
  readonly id: number
  login: string
  /** Organizations they belong to. */
  readonly orgs: Set<string>
}

export interface FakeItem {
  number: number
  title: string
  body: string
  pull: boolean
  state: "OPEN" | "CLOSED"
  stateReason: "COMPLETED" | "NOT_PLANNED" | null
  draft: boolean
  merged: boolean
  labels: Array<{ name: string; color: string }>
  assignees: Array<string>
  author: string
  checks: "SUCCESS" | "FAILURE" | "PENDING" | null
  review: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null
  updatedAt: string
  closedAt: string | null
  /** A pull request's size. */
  additions?: number
  deletions?: number
  changedFiles?: number
}

export interface FakeRepo {
  readonly id: number
  readonly nodeId: string
  owner: string
  name: string
  private: boolean
  collaborators: Set<number>
  items: Map<number, FakeItem>
  comments: Map<
    number,
    { id: number; body: string; author: string; number: number; review: boolean }
  >
  releases: Map<string, { tag: string; name: string; prerelease: boolean }>
  commits: Map<string, { sha: string; message: string; author: string }>
  files: Set<string>
}

interface FakeInstallation {
  readonly id: number
  readonly account: {
    readonly login: string
    readonly id: number
    readonly type: "User" | "Organization"
  }
  repos: Set<number>
  suspended: boolean
}

interface LogEntry {
  readonly id: number
  readonly guid: string
  readonly event: string
  readonly payload: Record<string, unknown>
  delivered_at: string
  status_code: number
  redelivery: boolean
}

export interface FakeCall {
  readonly method: string
  readonly path: string
  readonly auth: string
}

/**
 * What GitHub counts a request against: REST (`core`), GraphQL points, and search. The fake
 * counts a GraphQL search against the search limit as well as against GraphQL points.
 */
export type Resource = "core" | "graphql" | "search"

const color = "d73a4a"

const notFound = () => Response.json({ message: "Not Found" }, { status: 404 })

const who = (login: string) => ({ login, avatarUrl: `https://avatars.example/${login}` })

export class FakeGitHub {
  readonly origin: string
  readonly calls: Array<FakeCall> = []
  readonly users = new Map<number, FakeUser>()
  readonly repos = new Map<number, FakeRepo>()
  readonly installations = new Map<number, FakeInstallation>()
  /** Old full names (lower case) of renamed or transferred repositories. */
  readonly oldNames = new Map<string, number>()
  readonly moved = new Map<string, { repo: number; number: number }>()
  readonly log: Array<LogEntry> = []
  /** Each credential's limit per window, and how long a window lasts, in seconds. */
  readonly limits: Record<Resource, number> = { core: 5000, graphql: 5000, search: 30 }
  readonly windows: Record<Resource, number> = { core: 3600, graphql: 3600, search: 60 }
  /** What each bucket used of each resource in its current window, by `bucket resource`. */
  private readonly usage = new Map<string, { used: number; reset: number }>()
  /** Buckets under a secondary limit. */
  readonly secondary = new Set<string>()
  /** Whether webhooks reach the app (the server is reachable). */
  reachable = true
  /** Whether the delivery log answers. */
  logWorks = true
  /** Requests whose path (below the API's base) matches answer 502, as GitHub failing. */
  failing: RegExp | null = null
  /**
   * As a hostile host: where redirects point instead of the API's base, and the next page the
   * installation's repository list names.
   */
  redirectBase: string | null = null
  nextLink: string | null = null
  /** Bytes of filler in each GraphQL answer, as a hostile host's endless answer. */
  padding = 0
  /** An error type every repository in a GraphQL query answers with (`FORBIDDEN` for SSO). */
  graphqlFailure: string | null = null
  /** How webhooks reach the server: over the network unless a test host takes them. */
  send: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)
  /** How long user tokens live, in seconds. */
  userTokenSeconds = 8 * 60 * 60

  app: {
    id: number
    slug: string
    clientId: string
    clientSecret: string
    webhookSecret: string
    pem: string
    publicKey: string
    owner: string
    hookUrl: string
  } | null = null

  private readonly server: ReturnType<typeof Bun.serve>
  private nextId = 1000
  private readonly manifestCodes = new Map<
    string,
    { manifest: Record<string, unknown>; owner: string }
  >()
  private readonly codes = new Map<
    string,
    { user: number; challenge: string | null; redirect: string | null }
  >()
  readonly installationTokens = new Map<string, { installation: number; expiresAt: number }>()
  readonly userTokens = new Map<string, { user: number; expiresAt: number }>()
  readonly refreshTokens = new Map<string, { user: number; used: boolean }>()
  /** Conditional requests answered with 304. */
  notModified = 0
  /** Refresh requests answered, to count refreshes. */
  refreshes = 0
  /**
   * Awaited once a request's answer is made and before it is sent, by its path below the API's
   * base: holds an answer in flight while things change.
   */
  gate: ((path: string) => Promise<void> | undefined) | null = null

  constructor(readonly host: string) {
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => this.handle(request),
    })
    this.origin = `http://127.0.0.1:${this.server.port}`
  }

  get enterprise() {
    return this.host !== "github.com"
  }

  stop() {
    this.server.stop(true)
  }

  /** A bucket's use of a resource in its current window, started now when none runs. */
  private window(bucket: string, resource: Resource) {
    const key = `${bucket} ${resource}`
    let window = this.usage.get(key)
    if (window === undefined || window.reset <= Date.now() / 1000) {
      window = { used: 0, reset: Math.floor(Date.now() / 1000) + this.windows[resource] }
      this.usage.set(key, window)
    }
    return window
  }

  /** Spends the rest of a bucket's limit, as requests from elsewhere would, until `seconds` from now. */
  spend(bucket: string, resource: Resource, seconds: number) {
    this.usage.set(`${bucket} ${resource}`, {
      used: this.limits[resource],
      reset: Math.floor(Date.now() / 1000) + seconds,
    })
  }

  /** When a bucket's window for a resource ends, in epoch seconds. */
  resetOf(bucket: string, resource: Resource): number {
    return this.window(bucket, resource).reset
  }

  /** Sends the component's requests for this host here; others fail as unreachable. */
  readonly transport: Transport = async (host, url, init) => {
    if (host !== this.host) throw new Error(`${host} is not reachable in this test`)
    const real = new URL(url)
    const headers = new Headers(init.headers)
    headers.set("x-fake-host", real.hostname)
    return fetch(`${this.origin}${real.pathname}${real.search}`, {
      ...init,
      headers,
      redirect: "manual",
    })
  }

  private id() {
    return this.nextId++
  }

  user(login: string, orgs: ReadonlyArray<string> = []): FakeUser {
    const user = { id: this.id(), login, orgs: new Set(orgs) }
    this.users.set(user.id, user)
    return user
  }

  repo(
    owner: string,
    name: string,
    options: { private?: boolean; collaborators?: ReadonlyArray<FakeUser> } = {},
  ): FakeRepo {
    const id = this.id()
    const repo: FakeRepo = {
      id,
      nodeId: `R_${id}`,
      owner,
      name,
      private: options.private ?? false,
      collaborators: new Set((options.collaborators ?? []).map((user) => user.id)),
      items: new Map(),
      comments: new Map(),
      releases: new Map(),
      commits: new Map(),
      files: new Set(),
    }
    this.repos.set(id, repo)
    return repo
  }

  item(repo: FakeRepo, fields: Partial<FakeItem> & { title: string }): FakeItem {
    const number =
      Math.max(
        0,
        ...repo.items.keys(),
        ...[...this.moved.values()].filter((to) => to.repo === repo.id).map((to) => to.number),
      ) + 1
    const item: FakeItem = {
      number,
      body: "",
      pull: false,
      state: "OPEN",
      stateReason: null,
      draft: false,
      merged: false,
      labels: [],
      assignees: [],
      author: "octocat",
      checks: null,
      review: null,
      updatedAt: new Date().toISOString(),
      closedAt: null,
      ...fields,
    }
    repo.items.set(number, item)
    return item
  }

  /** Changes an item as someone on GitHub would. */
  touch(item: FakeItem, change: Partial<FakeItem>) {
    const updatedAt = new Date(
      Math.max(Date.now(), Date.parse(item.updatedAt) + 1000),
    ).toISOString()
    const closing = change.state === "CLOSED" && item.state !== "CLOSED"
    Object.assign(item, change, { updatedAt })
    if (closing) item.closedAt = updatedAt
    if (item.state === "OPEN") item.closedAt = null
  }

  /** The id of whoever holds a login now; one never seen gets its own. */
  userId(login: string): number {
    return [...this.users.values()].find((user) => user.login === login)?.id ?? this.user(login).id
  }

  rename(repo: FakeRepo, owner: string, name: string) {
    this.oldNames.set(`${repo.owner}/${repo.name}`.toLowerCase(), repo.id)
    repo.owner = owner
    repo.name = name
  }

  transfer(from: FakeRepo, number: number, to: FakeRepo): FakeItem {
    const item = from.items.get(number)!
    from.items.delete(number)
    const moved = this.item(to, { ...item })
    this.moved.set(`${from.id}/${number}`, { repo: to.id, number: moved.number })
    return moved
  }

  // --- Browser steps ---------------------------------------------------------------------------

  /** The admin creates the app from the posted manifest; GitHub redirects with this code. */
  createApp(manifest: string, owner: string): string {
    const code = randomBytes(12).toString("hex")
    this.manifestCodes.set(code, {
      manifest: JSON.parse(manifest) as Record<string, unknown>,
      owner,
    })
    return code
  }

  /** A person authorizes the app; GitHub redirects to the callback with this code. */
  authorize(user: FakeUser, authorizeUrl: string): { code: string; state: string } {
    const url = new URL(authorizeUrl)
    const code = randomBytes(12).toString("hex")
    this.codes.set(code, {
      user: user.id,
      challenge: url.searchParams.get("code_challenge"),
      redirect: url.searchParams.get("redirect_uri"),
    })
    return { code, state: url.searchParams.get("state") ?? "" }
  }

  /** Someone installs the app on an account, picking repositories. */
  install(
    account: FakeUser | { login: string; org: true },
    repos: ReadonlyArray<FakeRepo>,
  ): number {
    const id = this.id()
    this.installations.set(id, {
      id,
      account:
        "org" in account
          ? { login: account.login, id: this.id(), type: "Organization" }
          : { login: account.login, id: account.id, type: "User" },
      repos: new Set(repos.map((repo) => repo.id)),
      suspended: false,
    })
    return id
  }

  /** The install page, after installing, redirects to the callback with a code (OAuth on install). */
  installAndAuthorize(
    user: FakeUser,
    installUrl: string,
    repos: ReadonlyArray<FakeRepo>,
    org?: string,
  ) {
    const installation = this.install(org === undefined ? user : { login: org, org: true }, repos)
    const url = new URL(installUrl)
    // The install page passes `state` on; the authorization during installation uses PKCE-less codes.
    const code = randomBytes(12).toString("hex")
    this.codes.set(code, { user: user.id, challenge: null, redirect: null })
    return { installation, code, state: url.searchParams.get("state") ?? "" }
  }

  // --- Webhooks ----------------------------------------------------------------------------------

  /** Sends an event as GitHub does; with `lost` (or an unreachable server) only the log has it. */
  async deliver(
    event: string,
    payload: Record<string, unknown>,
    options: { lost?: boolean } = {},
  ): Promise<string> {
    const guid = crypto.randomUUID()
    const entry: LogEntry = {
      id: this.id(),
      guid,
      event,
      payload,
      delivered_at: new Date().toISOString(),
      status_code: 0,
      redelivery: false,
    }
    this.log.unshift(entry)
    if (options.lost === true || !this.reachable) {
      entry.status_code = 502
      return guid
    }
    entry.status_code = (await this.post(guid, event, JSON.stringify(payload))).status
    return guid
  }

  /** Redelivers a delivery under its own guid, as the "Redeliver" button does. */
  async redeliver(guid: string): Promise<number> {
    const entry = this.log.find((item) => item.guid === guid)!
    const again: LogEntry = {
      ...entry,
      id: this.id(),
      redelivery: true,
      delivered_at: new Date().toISOString(),
    }
    this.log.unshift(again)
    const response = await this.post(guid, entry.event, JSON.stringify(entry.payload))
    again.status_code = response.status
    return response.status
  }

  /** A raw POST to the app's webhook address, signed with `secret` (the app's by default). */
  async post(
    guid: string,
    event: string,
    body: string,
    secret = this.app!.webhookSecret,
  ): Promise<Response> {
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`
    return this.send(this.app!.hookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-delivery": guid,
        "x-github-event": event,
        "x-hub-signature-256": signature,
      },
      body,
    })
  }

  repoPayload(repo: FakeRepo) {
    return {
      id: repo.id,
      node_id: repo.nodeId,
      name: repo.name,
      full_name: `${repo.owner}/${repo.name}`,
      owner: { login: repo.owner },
      private: repo.private,
    }
  }

  installationOf(repo: FakeRepo): number {
    return [...this.installations.values()].find((installation) => installation.repos.has(repo.id))!
      .id
  }

  // --- The server ------------------------------------------------------------------------------

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const realHost = request.headers.get("x-fake-host") ?? this.host
    const auth = request.headers.get("authorization") ?? ""
    this.calls.push({
      method: request.method,
      path: `${realHost}${url.pathname}${url.search}`,
      auth: auth.split(" ")[0] ?? "",
    })
    let path = url.pathname
    let api = false
    let graphql = false
    if (this.enterprise) {
      if (realHost !== this.host) return new Response("wrong host", { status: 421 })
      if (path === "/api/graphql") graphql = true
      else if (path.startsWith("/api/v3/")) {
        api = true
        path = path.slice("/api/v3".length)
      }
    } else if (realHost === "api.github.com") {
      if (path === "/graphql") graphql = true
      else api = true
    } else if (realHost !== "github.com") return new Response("wrong host", { status: 421 })
    if (this.failing?.test(path) === true) return new Response("unicorn", { status: 502 })
    const credential = this.credential(auth)
    const bucket =
      credential === null
        ? null
        : `${credential.kind}:${credential.kind === "installation" ? credential.installation : credential.kind === "user" ? credential.user : "app"}`
    if (bucket !== null && this.secondary.has(bucket)) {
      return Response.json(
        { message: "You have exceeded a secondary rate limit" },
        { status: 403, headers: { "retry-after": "60" } },
      )
    }
    // Requests to the API with a credential count; the OAuth endpoints and anonymous ones do not.
    const resources: Array<Resource> = []
    if (bucket !== null && graphql) {
      resources.push("graphql")
      if (/\bsearch\(/.test(await request.clone().text())) resources.push("search")
    } else if (bucket !== null && api) {
      resources.push(path.startsWith("/search/") ? "search" : "core")
    }
    const windows = resources.map((resource) => ({
      resource,
      window: this.window(bucket!, resource),
    }))
    const spent = windows.find(({ resource, window }) => window.used >= this.limits[resource])
    if (spent !== undefined) {
      // REST refuses with 403; GraphQL answers 200 with a `RATE_LIMITED` error.
      const message = `API rate limit exceeded for ${bucket}.`
      const answer = graphql
        ? Response.json({ errors: [{ type: "RATE_LIMITED", message }] })
        : Response.json({ message }, { status: 403 })
      this.limitHeaders(answer, spent.resource, spent.window)
      return answer
    }
    const answer = graphql
      ? await this.graphql(request, credential)
      : api
        ? await this.api(request, path, url, credential)
        : await this.web(request, path)
    // A conditional request answered 304 costs nothing.
    if (answer.status !== 304) for (const { window } of windows) window.used++
    // The headers tell of the scarcest one: a search that spends the search limit says so.
    const counted = windows.toSorted(
      (a, b) => this.limits[a.resource] - a.window.used - (this.limits[b.resource] - b.window.used),
    )[0]
    if (counted !== undefined) this.limitHeaders(answer, counted.resource, counted.window)
    await this.gate?.(path)
    return answer
  }

  private limitHeaders(
    answer: Response,
    resource: Resource,
    window: { readonly used: number; readonly reset: number },
  ) {
    const limit = this.limits[resource]
    answer.headers.set("x-ratelimit-limit", String(limit))
    answer.headers.set("x-ratelimit-remaining", String(Math.max(0, limit - window.used)))
    answer.headers.set("x-ratelimit-used", String(window.used))
    answer.headers.set("x-ratelimit-reset", String(window.reset))
    answer.headers.set("x-ratelimit-resource", resource)
  }

  private credential(
    auth: string,
  ):
    | { kind: "app" }
    | { kind: "installation"; installation: number }
    | { kind: "user"; user: number }
    | { kind: "basic"; clientId: string; secret: string }
    | null {
    if (auth.startsWith("Basic ")) {
      const [clientId, secret] = atob(auth.slice(6)).split(":")
      return { kind: "basic", clientId: clientId ?? "", secret: secret ?? "" }
    }
    if (!auth.startsWith("Bearer ")) return null
    const token = auth.slice(7)
    const installation = this.installationTokens.get(token)
    if (installation !== undefined && installation.expiresAt > Date.now())
      return { kind: "installation", installation: installation.installation }
    const user = this.userTokens.get(token)
    if (user !== undefined && user.expiresAt > Date.now()) return { kind: "user", user: user.user }
    if (this.app !== null && token.split(".").length === 3) {
      const [header, payload, signature] = token.split(".")
      const ok = verify(
        "sha256",
        Buffer.from(`${header}.${payload}`),
        createPublicKey(this.app.publicKey),
        Buffer.from(signature!, "base64url"),
      )
      const claims = JSON.parse(Buffer.from(payload!, "base64url").toString()) as {
        exp: number
        iss: string
      }
      if (ok && claims.exp > Date.now() / 1000 && claims.iss === this.app.clientId)
        return { kind: "app" }
    }
    return null
  }

  private etagged(request: Request, body: unknown, status = 200): Response {
    const text = JSON.stringify(body)
    const etag = `"${createHash("sha1").update(text).digest("hex")}"`
    if (request.headers.get("if-none-match") === etag) {
      this.notModified++
      return new Response(null, { status: 304, headers: { etag } })
    }
    return new Response(text, { status, headers: { etag, "content-type": "application/json" } })
  }

  private apiBase() {
    return this.enterprise ? `https://${this.host}/api/v3` : "https://api.github.com"
  }

  private webBase() {
    return `https://${this.host}`
  }

  /** Whether a credential may read a repository. */
  private reads(credential: ReturnType<FakeGitHub["credential"]>, repo: FakeRepo): boolean {
    if (credential === null || credential.kind === "basic" || credential.kind === "app")
      return !repo.private && credential !== null
    if (credential.kind === "installation") {
      const installation = this.installations.get(credential.installation)!
      return !installation.suspended && (!repo.private || installation.repos.has(repo.id))
    }
    // A user's token of the app: their own access, within the app's installations.
    if (!repo.private) return true
    const installed = [...this.installations.values()].some(
      (installation) => !installation.suspended && installation.repos.has(repo.id),
    )
    return installed && repo.collaborators.has(credential.user)
  }

  private restRepo(repo: FakeRepo) {
    return {
      id: repo.id,
      node_id: repo.nodeId,
      name: repo.name,
      full_name: `${repo.owner}/${repo.name}`,
      owner: { login: repo.owner },
      private: repo.private,
      visibility: repo.private ? "private" : "public",
    }
  }

  private async web(request: Request, path: string): Promise<Response> {
    if (request.method === "POST" && path === "/login/oauth/access_token") {
      const form = new URLSearchParams(await request.text())
      if (
        this.app === null ||
        form.get("client_id") !== this.app.clientId ||
        form.get("client_secret") !== this.app.clientSecret
      ) {
        return Response.json({ error: "incorrect_client_credentials" })
      }
      let user: number
      if (form.get("grant_type") === "refresh_token") {
        this.refreshes++
        const refresh = this.refreshTokens.get(form.get("refresh_token") ?? "")
        if (refresh === undefined || refresh.used)
          return Response.json({ error: "bad_refresh_token" })
        refresh.used = true
        user = refresh.user
      } else {
        const code = this.codes.get(form.get("code") ?? "")
        this.codes.delete(form.get("code") ?? "")
        if (code === undefined) return Response.json({ error: "bad_verification_code" })
        if (code.challenge !== null) {
          const verifier = form.get("code_verifier") ?? ""
          if (createHash("sha256").update(verifier).digest("base64url") !== code.challenge) {
            return Response.json({ error: "bad_verification_code" })
          }
        }
        if (code.redirect !== null && code.redirect !== form.get("redirect_uri"))
          return Response.json({ error: "redirect_uri_mismatch" })
        user = code.user
      }
      const access = `ghu_${randomBytes(16).toString("hex")}`
      const refresh = `ghr_${randomBytes(16).toString("hex")}`
      this.userTokens.set(access, { user, expiresAt: Date.now() + this.userTokenSeconds * 1000 })
      this.refreshTokens.set(refresh, { user, used: false })
      return Response.json({
        access_token: access,
        expires_in: this.userTokenSeconds,
        refresh_token: refresh,
        refresh_token_expires_in: 15_811_200,
        token_type: "bearer",
        scope: "",
      })
    }
    return new Response("not found", { status: 404 })
  }

  private async api(
    request: Request,
    path: string,
    url: URL,
    credential: ReturnType<FakeGitHub["credential"]>,
  ): Promise<Response> {
    const segments = path.split("/").filter((segment) => segment !== "")
    const method = request.method

    if (method === "POST" && segments[0] === "app-manifests" && segments[2] === "conversions") {
      const entry = this.manifestCodes.get(segments[1]!)
      this.manifestCodes.delete(segments[1]!)
      if (entry === undefined) return notFound()
      const { privateKey, publicKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs1", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      })
      const hook = entry.manifest.hook_attributes as { url: string }
      this.app = {
        id: this.id(),
        slug: "audit-test",
        clientId: `Iv1.${randomBytes(8).toString("hex")}`,
        clientSecret: randomBytes(20).toString("hex"),
        webhookSecret: randomBytes(20).toString("hex"),
        pem: privateKey,
        publicKey,
        owner: entry.owner,
        hookUrl: hook.url,
      }
      return Response.json(
        {
          id: this.app.id,
          slug: this.app.slug,
          name: entry.manifest.name,
          owner: { login: entry.owner, type: "User" },
          html_url: `${this.webBase()}/apps/${this.app.slug}`,
          client_id: this.app.clientId,
          client_secret: this.app.clientSecret,
          webhook_secret: this.app.webhookSecret,
          pem: this.app.pem,
        },
        { status: 201 },
      )
    }

    if (segments[0] === "app") {
      if (credential?.kind !== "app")
        return Response.json({ message: "A JSON web token could not be decoded" }, { status: 401 })
      if (segments[1] === "installations" && segments[3] === "access_tokens" && method === "POST") {
        const installation = this.installations.get(Number(segments[2]))
        if (installation === undefined || installation.suspended) return notFound()
        const token = `ghs_${randomBytes(16).toString("hex")}`
        const expiresAt = Date.now() + 60 * 60_000
        this.installationTokens.set(token, { installation: installation.id, expiresAt })
        return Response.json(
          { token, expires_at: new Date(expiresAt).toISOString() },
          { status: 201 },
        )
      }
      if (segments[1] === "installations" && segments.length === 3) {
        const installation = this.installations.get(Number(segments[2]))
        return installation === undefined
          ? notFound()
          : Response.json(this.installationBody(installation))
      }
      if (segments[1] === "hook" && segments[2] === "deliveries") {
        if (!this.logWorks) return Response.json({ message: "Server Error" }, { status: 502 })
        if (segments.length === 3) {
          return Response.json(
            this.log.map((entry) => ({
              id: entry.id,
              guid: entry.guid,
              delivered_at: entry.delivered_at,
              redelivery: entry.redelivery,
              status_code: entry.status_code,
              event: entry.event,
            })),
          )
        }
        const entry = this.log.find((item) => item.id === Number(segments[3]))
        return entry === undefined
          ? notFound()
          : Response.json({
              id: entry.id,
              guid: entry.guid,
              event: entry.event,
              request: { headers: {}, payload: entry.payload },
            })
      }
      return notFound()
    }

    if (method === "DELETE" && segments[0] === "applications" && segments[2] === "grant") {
      if (
        credential?.kind !== "basic" ||
        credential.clientId !== this.app?.clientId ||
        credential.secret !== this.app.clientSecret
      ) {
        return Response.json({ message: "Requires authentication" }, { status: 401 })
      }
      const { access_token } = (await request.json()) as { access_token: string }
      // GitHub wants a valid token here: an expired one revokes nothing.
      const given = this.userTokens.get(access_token)
      if (given === undefined || given.expiresAt <= Date.now()) return notFound()
      const owner = given.user
      for (const [token, value] of this.userTokens)
        if (value.user === owner) this.userTokens.delete(token)
      for (const [token, value] of this.refreshTokens)
        if (value.user === owner) this.refreshTokens.delete(token)
      return new Response(null, { status: 204 })
    }

    if (segments[0] === "installation" && segments[1] === "repositories") {
      if (credential?.kind !== "installation")
        return Response.json({ message: "Bad credentials" }, { status: 401 })
      const installation = this.installations.get(credential.installation)!
      const repositories = [...installation.repos].map((id) => this.restRepo(this.repos.get(id)!))
      return Response.json(
        { total_count: repositories.length, repositories },
        this.nextLink === null ? {} : { headers: { link: `<${this.nextLink}>; rel="next"` } },
      )
    }

    if (segments[0] === "user") {
      if (credential?.kind !== "user")
        return Response.json({ message: "Bad credentials" }, { status: 401 })
      const user = this.users.get(credential.user)!
      if (segments.length === 1) return Response.json({ id: user.id, login: user.login })
      // Installations on their account or organizations, and those with a repository they collaborate on.
      const reachable = [...this.installations.values()].filter(
        (installation) =>
          installation.account.login === user.login ||
          user.orgs.has(installation.account.login) ||
          [...installation.repos].some((id) => this.repos.get(id)?.collaborators.has(user.id)),
      )
      if (segments[1] === "installations" && segments.length === 2) {
        return Response.json({
          total_count: reachable.length,
          installations: reachable.map((item) => this.installationBody(item)),
        })
      }
      if (segments[1] === "installations" && segments[3] === "repositories") {
        const installation = reachable.find((item) => item.id === Number(segments[2]))
        if (installation === undefined) return notFound()
        const repositories = [...installation.repos]
          .map((id) => this.repos.get(id)!)
          .filter((repo) => repo.collaborators.has(user.id))
          .map((repo) => this.restRepo(repo))
        return this.etagged(request, { total_count: repositories.length, repositories })
      }
      return notFound()
    }

    if (segments[0] === "repos" && segments.length >= 3) {
      const full = `${segments[1]}/${segments[2]}`.toLowerCase()
      const current = [...this.repos.values()].find(
        (repo) => `${repo.owner}/${repo.name}`.toLowerCase() === full,
      )
      if (current === undefined) {
        const moved = this.oldNames.get(full)
        if (moved === undefined) return notFound()
        const rest = segments.slice(3).join("/")
        return new Response(null, {
          status: 301,
          headers: {
            location: `${this.redirectBase ?? this.apiBase()}/repositories/${moved}${rest === "" ? "" : `/${rest}`}`,
          },
        })
      }
      return this.repository(request, current, segments.slice(3), url, credential)
    }

    if (segments[0] === "repositories" && segments[1] !== undefined) {
      const repo = this.repos.get(Number(segments[1]))
      if (repo === undefined) return notFound()
      return this.repository(request, repo, segments.slice(2), url, credential)
    }
    return notFound()
  }

  private repository(
    request: Request,
    repo: FakeRepo,
    rest: ReadonlyArray<string>,
    url: URL,
    credential: ReturnType<FakeGitHub["credential"]>,
  ): Response {
    if (!this.reads(credential, repo)) return notFound()
    if (rest.length === 0) return this.etagged(request, this.restRepo(repo))
    if (rest[0] === "issues" && rest.length === 1) {
      const since = Date.parse(url.searchParams.get("since") ?? "1970-01-01")
      const items = [...repo.items.values()]
        .filter((item) => Date.parse(item.updatedAt) >= since)
        .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .map((item) => ({ number: item.number, updated_at: item.updatedAt, title: item.title }))
      return this.etagged(request, items)
    }
    if (rest[0] === "issues" && rest[1] === "comments" && rest[2] !== undefined) {
      const comment = repo.comments.get(Number(rest[2]))
      if (comment === undefined || comment.review) return notFound()
      return Response.json({
        id: comment.id,
        body: comment.body,
        user: { login: comment.author, avatar_url: `https://avatars.example/${comment.author}` },
        html_url: `${this.webBase()}/${repo.owner}/${repo.name}/issues/${comment.number}#issuecomment-${comment.id}`,
        updated_at: new Date().toISOString(),
        issue_url: `${this.apiBase()}/repos/${repo.owner}/${repo.name}/issues/${comment.number}`,
      })
    }
    if (rest[0] === "pulls" && rest[1] === "comments" && rest[2] !== undefined) {
      const comment = repo.comments.get(Number(rest[2]))
      if (comment === undefined || !comment.review) return notFound()
      return Response.json({
        id: comment.id,
        body: comment.body,
        user: { login: comment.author },
        html_url: `${this.webBase()}/${repo.owner}/${repo.name}/pull/${comment.number}#discussion_r${comment.id}`,
        updated_at: new Date().toISOString(),
        pull_request_url: `${this.apiBase()}/repos/${repo.owner}/${repo.name}/pulls/${comment.number}`,
      })
    }
    if (rest[0] === "issues" && rest[1] !== undefined) {
      const number = Number(rest[1])
      const moved = this.moved.get(`${repo.id}/${number}`)
      if (moved !== undefined) {
        return new Response(null, {
          status: 301,
          headers: {
            location: `${this.redirectBase ?? this.apiBase()}/repositories/${moved.repo}/issues/${moved.number}`,
          },
        })
      }
      const item = repo.items.get(number)
      if (item === undefined) return notFound()
      return Response.json({
        number: item.number,
        title: item.title,
        body: item.body,
        state: item.state.toLowerCase(),
        state_reason:
          item.state === "CLOSED" ? (item.stateReason ?? "completed").toLowerCase() : null,
        html_url: `${this.webBase()}/${repo.owner}/${repo.name}/${item.pull ? "pull" : "issues"}/${item.number}`,
        repository_url: `${this.apiBase()}/repos/${repo.owner}/${repo.name}`,
        updated_at: item.updatedAt,
        closed_at: item.closedAt,
        assignees: item.assignees.map((login) => ({ id: this.userId(login), login })),
        ...(item.pull ? { pull_request: { merged_at: item.merged ? item.closedAt : null } } : {}),
      })
    }
    return notFound()
  }

  private installationBody(installation: FakeInstallation) {
    return {
      id: installation.id,
      app_id: this.app?.id,
      account: installation.account,
      suspended_at: installation.suspended ? new Date().toISOString() : null,
    }
  }

  // --- GraphQL ---------------------------------------------------------------------------------

  private async graphql(
    request: Request,
    credential: ReturnType<FakeGitHub["credential"]>,
  ): Promise<Response> {
    if (credential === null || credential.kind === "basic" || credential.kind === "app") {
      return Response.json({ message: "Bad credentials" }, { status: 401 })
    }
    const { query, variables } = (await request.json()) as {
      query: string
      variables: Record<string, unknown>
    }
    this.queries.push(query)
    if (/\bsearch\(/.test(query))
      return Response.json({
        data: { search: { nodes: this.search(String(variables.q), credential) } },
      })
    const data: Record<string, unknown> = {}
    const errors: Array<{ type: string; path: Array<string>; message: string }> = []
    for (const match of query.matchAll(
      /(k\d+): repository\(owner: \$(o\d+), name: \$(n\d+)\) \{ \.\.\.Repo ([^\n]*)\}/g,
    )) {
      const [, alias, ownerVar, nameVar, inner] = match
      const full = `${variables[ownerVar!]}/${variables[nameVar!]}`.toLowerCase()
      const repo = [...this.repos.values()].find(
        (item) => `${item.owner}/${item.name}`.toLowerCase() === full,
      )
      if (this.graphqlFailure !== null) {
        data[alias!] = null
        errors.push({ type: this.graphqlFailure, path: [alias!], message: "Refused" })
        continue
      }
      if (repo === undefined || !this.reads(credential, repo)) {
        data[alias!] = null
        errors.push({
          type: "NOT_FOUND",
          path: [alias!],
          message: "Could not resolve to a Repository",
        })
        continue
      }
      const answer: Record<string, unknown> = this.gqlRepo(repo)
      const item = /item: issueOrPullRequest\(number: \$(x\d+)\)/.exec(inner!)
      if (item !== null) {
        const found = repo.items.get(Number(variables[item[1]!]))
        answer.item = found === undefined ? null : this.gqlItem(repo, found)
        if (found === undefined)
          errors.push({
            type: "NOT_FOUND",
            path: [alias!, "item"],
            message: "Could not resolve to an issue or pull request",
          })
      }
      const commit = /commit: object\(expression: \$(x\d+)\)/.exec(inner!)
      if (commit !== null) {
        const sha = String(variables[commit[1]!])
        const found = [...repo.commits.values()].find((candidate) => candidate.sha.startsWith(sha))
        answer.commit =
          found === undefined
            ? null
            : {
                __typename: "Commit",
                oid: found.sha,
                messageHeadline: found.message,
                committedDate: new Date().toISOString(),
                url: `${this.webBase()}/${repo.owner}/${repo.name}/commit/${found.sha}`,
                author: {
                  name: found.author,
                  user: {
                    login: found.author,
                    avatarUrl: `https://avatars.example/${found.author}`,
                  },
                },
                statusCheckRollup: { state: "SUCCESS" },
              }
      }
      const release = /release\(tagName: \$(x\d+)\)/.exec(inner!)
      if (release !== null) {
        const found = repo.releases.get(String(variables[release[1]!]))
        answer.release =
          found === undefined
            ? null
            : {
                name: found.name,
                tagName: found.tag,
                url: `${this.webBase()}/${repo.owner}/${repo.name}/releases/tag/${found.tag}`,
                isPrerelease: found.prerelease,
                isDraft: false,
                publishedAt: new Date().toISOString(),
                author: { login: "octocat" },
              }
      }
      for (const file of inner!.matchAll(/(file\d+): object\(expression: \$(x\d+_\d+)\)/g)) {
        answer[file[1]!] = repo.files.has(String(variables[file[2]!]))
          ? { __typename: "Blob" }
          : null
      }
      data[alias!] = answer
    }
    const filler = this.padding === 0 ? {} : { filler: "x".repeat(this.padding) }
    return Response.json(errors.length === 0 ? { data, ...filler } : { data, errors, ...filler })
  }

  /** The queries the component sent, for checking batching. */
  readonly queries: Array<string> = []

  private gqlRepo(repo: FakeRepo) {
    return {
      databaseId: repo.id,
      nameWithOwner: `${repo.owner}/${repo.name}`,
      isPrivate: repo.private,
      visibility: repo.private ? "PRIVATE" : "PUBLIC",
      url: `${this.webBase()}/${repo.owner}/${repo.name}`,
      description: `About ${repo.name}`,
      stargazerCount: 3,
      pushedAt: new Date().toISOString(),
      primaryLanguage: { name: "TypeScript" },
      owner: { login: repo.owner, avatarUrl: `https://avatars.example/${repo.owner}` },
    }
  }

  private gqlItem(repo: FakeRepo, item: FakeItem) {
    const common = {
      number: item.number,
      title: item.title,
      state: item.pull && item.merged ? "MERGED" : item.state,
      url: `${this.webBase()}/${repo.owner}/${repo.name}/${item.pull ? "pull" : "issues"}/${item.number}`,
      updatedAt: item.updatedAt,
      repository: {
        databaseId: repo.id,
        nameWithOwner: `${repo.owner}/${repo.name}`,
        isPrivate: repo.private,
        visibility: repo.private ? "PRIVATE" : "PUBLIC",
      },
      author: who(item.author),
      assignees: { nodes: item.assignees.map(who) },
      comments: {
        totalCount: [...repo.comments.values()].filter(
          (comment) => comment.number === item.number && !comment.review,
        ).length,
      },
      labels: {
        nodes:
          item.labels.length === 0
            ? []
            : item.labels.map((label) => ({ name: label.name, color: label.color || color })),
      },
    }
    return item.pull
      ? {
          __typename: "PullRequest",
          ...common,
          isDraft: item.draft,
          merged: item.merged,
          reviewDecision: item.review,
          additions: item.additions ?? 0,
          deletions: item.deletions ?? 0,
          changedFiles: item.changedFiles ?? 0,
          commits: {
            nodes: [
              {
                commit: { statusCheckRollup: item.checks === null ? null : { state: item.checks } },
              },
            ],
          },
        }
      : {
          __typename: "Issue",
          ...common,
          stateReason: item.state === "CLOSED" ? (item.stateReason ?? "COMPLETED") : null,
        }
  }

  private search(q: string, credential: ReturnType<FakeGitHub["credential"]>) {
    const owners = [...q.matchAll(/\b(?:org|user):(\S+)/g)].map((match) => match[1]!.toLowerCase())
    const words = q
      .replace(/\b(?:org|user|in):\S+/g, "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter((word) => word !== "")
    const nodes: Array<unknown> = []
    for (const repo of this.repos.values()) {
      if (
        !this.reads(credential, repo) ||
        (owners.length > 0 && !owners.includes(repo.owner.toLowerCase()))
      )
        continue
      for (const item of repo.items.values()) {
        if (words.every((word) => item.title.toLowerCase().includes(word)))
          nodes.push(this.gqlItem(repo, item))
      }
    }
    return nodes
  }
}
