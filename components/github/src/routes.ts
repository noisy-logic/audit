/**
 * Routes under `/api/components/github`. Admin routes need the component's `manage` permission;
 * the person's own routes need the workspace's connect policy. The browser flows end on pages of
 * the component: `/x/github` (setup) and `/x/github/connect` (a person's account).
 */
import type { ComponentUserRequest, ServerHost } from "@audit/component-sdk/server"
import { AccountTaken, type Accounts } from "./accounts.ts"
import type { App, Apps } from "./apps.ts"
import { DOTCOM, endpoints } from "./client.ts"
import type { Installations } from "./installations.ts"
import { InstallationRefused } from "./installations.ts"
import type { Policy } from "./policy.ts"
import { challengeOf, type States } from "./states.ts"
import type { Health } from "./sync.ts"

export interface RouteDeps {
  readonly host: ServerHost
  readonly apps: Apps
  readonly accounts: Accounts
  readonly installations: Installations
  readonly policy: Policy
  readonly states: States
  readonly health: (app: string) => Promise<Health>
}

/** Read-only on GitHub; `members` lets membership events reach us, to drop answers on time. */
export const PERMISSIONS = {
  metadata: "read",
  contents: "read",
  issues: "read",
  pull_requests: "read",
  checks: "read",
  statuses: "read",
  members: "read",
} as const

export const EVENTS = [
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_review_thread",
  "check_suite",
  "check_run",
  "status",
  "release",
  "push",
  "repository",
  "public",
  "member",
  "membership",
  "organization",
  "team",
  "team_add",
] as const

const json = (body: unknown, status = 200, cookie: string | null = null) => {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" })
  if (cookie !== null) headers.append("set-cookie", cookie)
  return new Response(JSON.stringify(body), { status, headers })
}

/** Text for an HTML attribute or element. */
const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

const problem = (status: number, message: string) => json({ message }, status)

/** A redirect to one of the component's pages; flows end there, never at an outside address. */
const toPage = (host: ServerHost, path: string, params: Record<string, string>) => {
  const url = new URL(`/x/github${path}`, host.url)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  return new Response(null, {
    status: 303,
    headers: { location: url.href, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  })
}

const body = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const value = (await request.json()) as unknown
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export const registerRoutes = (deps: RouteDeps): void => {
  const { host, apps, accounts, installations, policy, states } = deps
  const base = host.url.replace(/\/+$/, "")
  /**
   * Each app has its own callback: a code GitHub sends there goes only to that app's token
   * endpoint, and a state started for another app is refused before the code goes anywhere. With one
   * callback for all, a hostile host could relay a code from github.com to its own token endpoint.
   */
  const callbackOf = (app: string) => `${base}/api/components/github/oauth/callback/${app}`

  const manager = async (request: ComponentUserRequest) =>
    host.people.holds(request.user.id, "manage")

  const admin =
    (handler: (request: ComponentUserRequest) => Promise<Response>) =>
    async (request: ComponentUserRequest) =>
      (await manager(request))
        ? handler(request)
        : problem(403, "Only people who set up GitHub may do this")

  const appParam = async (request: ComponentUserRequest): Promise<App | null> =>
    apps.get(request.params.app ?? "")

  /** The authorization page of an app, with a fresh state (and PKCE) bound to this browser. */
  const authorize = async (
    request: ComponentUserRequest,
    app: App,
    purpose: "connect" | "install",
  ) => {
    const created = await states.create(request.request, request.user.id, {
      purpose,
      host: app.host,
      app: app.id,
      owner: null,
      public: false,
      // The install page takes no PKCE challenge; the authorization it asks for on the way is
      // bound by the state alone.
      pkce: purpose === "connect",
    })
    const url =
      purpose === "install"
        ? new URL(`${endpoints(app.host).web}/apps/${app.slug}/installations/new`)
        : new URL(`${endpoints(app.host).web}/login/oauth/authorize`)
    url.searchParams.set("state", created.state)
    if (purpose === "connect") {
      url.searchParams.set("client_id", app.clientId)
      url.searchParams.set("redirect_uri", callbackOf(app.id))
      url.searchParams.set("code_challenge", challengeOf(created.verifier!))
      url.searchParams.set("code_challenge_method", "S256")
    }
    return json({ url: url.href }, 200, created.cookie)
  }

  // --- Setup ------------------------------------------------------------------------------------

  host.http.route(
    "GET",
    "/admin",
    admin(async () => {
      const list = await apps.list()
      const all = await apps.installations()
      return json({
        hosts: [...policy.hosts],
        apps: await Promise.all(
          list.map(async (app) => ({
            id: app.id,
            host: app.host,
            slug: app.slug,
            owner: app.ownerLogin,
            ownerType: app.ownerType,
            public: app.public,
            url: app.htmlUrl,
            events: await deps.health(app.id),
            installations: all
              .filter((installation) => installation.app === app.id)
              .map((installation) => ({
                id: installation.id,
                account: installation.accountLogin,
                accountType: installation.accountType,
                suspended: installation.suspended,
                confirmed: installation.confirmed,
              })),
          })),
        ),
      })
    }),
  )

  /** Starts registering an app: the form the browser posts to GitHub, with the manifest. */
  host.http.route(
    "POST",
    "/apps",
    admin(async (request) => {
      const input = await body(request.request)
      const target = String(input.host ?? DOTCOM)
        .trim()
        .toLowerCase()
      const owner =
        typeof input.owner === "string" && input.owner.trim() !== "" ? input.owner.trim() : null
      if (!policy.hosts.has(target))
        return problem(400, "Add that host to the Enterprise hosts first")
      if (owner !== null && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner))
        return problem(400, "That is not an organization login")
      if (owner !== null && !(await policy.ownerAllowed(owner)))
        return problem(400, "That organization is not allowed here")
      const app = crypto.randomUUID()
      const isPublic = input.public === true
      const web = endpoints(target).web
      const github =
        owner === null
          ? `${web}/settings/apps/new`
          : `${web}/organizations/${owner}/settings/apps/new`
      const manifest = {
        name: `Audit ${new URL(base).hostname}`.slice(0, 34),
        url: base,
        hook_attributes: { url: `${base}/hooks/github/webhook/${app}`, active: true },
        redirect_url: `${base}/api/components/github/apps/created`,
        callback_urls: [callbackOf(app)],
        request_oauth_on_install: true,
        public: isPublic,
        default_permissions: PERMISSIONS,
        default_events: EVENTS,
      }
      const created = await states.create(request.request, request.user.id, {
        purpose: "manifest",
        host: target,
        app,
        owner,
        public: isPublic,
        form: { target: github, manifest: JSON.stringify(manifest) },
      })
      // The browser opens `url`, which posts the manifest to GitHub (see `/apps/form`).
      return json(
        {
          url: `${base}/api/components/github/apps/form?state=${encodeURIComponent(created.state)}`,
          manifest: JSON.stringify(manifest),
        },
        200,
        created.cookie,
      )
    }),
  )

  /**
   * The page that posts the manifest to GitHub: the app's own policy only lets forms post to
   * itself, so this one page, opened by the admin who started the flow, carries its own policy
   * allowing exactly the GitHub host of that flow, and nothing else (no other script, no framing).
   */
  host.http.route(
    "GET",
    "/apps/form",
    admin(async (request) => {
      const value = request.query.get("state")
      const form = await states.form(request.request, value, request.user.id)
      if (form === null || value === null) return toPage(host, "/", { error: "state" })
      const action = new URL(form.target)
      action.searchParams.set("state", value)
      const nonce = crypto.randomUUID().replaceAll("-", "")
      const html = `<!doctype html><html><head><meta charset="utf-8"><title>GitHub</title></head><body>
<form id="manifest" method="post" action="${escape(action.href)}"><input type="hidden" name="manifest" value="${escape(form.manifest)}"><noscript><button type="submit">Continue to GitHub</button></noscript></form>
<script nonce="${nonce}">document.getElementById("manifest").submit()</script></body></html>`
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
          "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; form-action ${action.origin}; base-uri 'none'; frame-ancestors 'none'`,
        },
      })
    }),
  )

  /** GitHub sends the admin back here with a code to trade, within an hour, for the app's keys. */
  host.http.route("GET", "/apps/created", async (request) => {
    if (!(await manager(request))) return toPage(host, "/", { error: "forbidden" })
    const state = await states.consume(
      request.request,
      request.query.get("state"),
      request.user.id,
      ["manifest"],
    )
    const code = request.query.get("code") ?? ""
    if (state === null || state.app === null || !/^[A-Za-z0-9_-]{1,100}$/.test(code)) {
      return toPage(host, "/", { error: "state" })
    }
    const reply = await apps.client.request(
      `${endpoints(state.host).api}/app-manifests/${code}/conversions`,
      {
        credential: null,
        method: "POST",
      },
    )
    const app = reply.body as {
      id?: number
      slug?: string
      client_id?: string
      client_secret?: string
      webhook_secret?: string
      pem?: string
      html_url?: string
      owner?: { login?: string; type?: string }
    } | null
    if (
      reply.status !== 201 ||
      typeof app?.id !== "number" ||
      typeof app.slug !== "string" ||
      typeof app.client_id !== "string" ||
      typeof app.client_secret !== "string" ||
      typeof app.webhook_secret !== "string" ||
      typeof app.pem !== "string" ||
      typeof app.owner?.login !== "string"
    ) {
      return toPage(host, "/", { error: "conversion" })
    }
    if (!(await policy.ownerAllowed(app.owner.login))) return toPage(host, "/", { error: "owner" })
    await host.secrets.set(`app.${state.app}.pem`, app.pem)
    await host.secrets.set(`app.${state.app}.client_secret`, app.client_secret)
    await host.secrets.set(`app.${state.app}.webhook_secret`, app.webhook_secret)
    await host.db.query(
      `insert into apps (id, host, app_id, slug, client_id, owner_login, owner_type, html_url, public, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        state.app,
        state.host,
        app.id,
        app.slug,
        app.client_id,
        app.owner.login,
        app.owner.type ?? "User",
        app.html_url ?? `${endpoints(state.host).web}/apps/${app.slug}`,
        state.public,
        request.user.id,
      ],
    )
    await host.trail.record({
      action: "app.registered",
      as: request.person,
      details: { host: state.host, app: app.slug, owner: app.owner.login },
    })
    return toPage(host, "/", { registered: state.app })
  })

  /**
   * The app's latest deliveries, newest first, and whether each was handled, waits to be tried
   * again or failed: for the setup page. Payloads stay on the server.
   */
  host.http.route(
    "GET",
    "/apps/:app/deliveries",
    admin(async (request) => {
      const app = await appParam(request)
      if (app === null) return problem(404, "No such app")
      const rows = await host.db.query<{
        id: string
        event: string
        source: string
        received_at: Date
        attempts: number
        retry_at: Date | null
        processed_at: Date | null
        error: string | null
      }>(
        `select id, event, source, received_at, attempts, retry_at, processed_at, error
         from deliveries where app = $1 order by received_at desc limit 50`,
        [app.id],
      )
      return json(
        rows.map((row) => ({
          id: row.id,
          event: row.event,
          source: row.source,
          receivedAt: row.received_at.toISOString(),
          attempts: row.attempts,
          state: row.processed_at !== null ? "handled" : row.error !== null ? "failing" : "waiting",
          retryAt: row.retry_at?.toISOString() ?? null,
          error: row.error,
        })),
      )
    }),
  )

  /** The page where the admin installs the app on an account (again, for another one). */
  host.http.route(
    "POST",
    "/apps/:app/install",
    admin(async (request) => {
      const app = await appParam(request)
      return app === null ? problem(404, "No such app") : authorize(request, app, "install")
    }),
  )

  host.http.route(
    "POST",
    "/apps/:app/installations/:installation/confirm",
    admin(async (request) => {
      const app = await appParam(request)
      const id = Number(request.params.installation)
      if (app === null || !Number.isSafeInteger(id)) return problem(404, "No such installation")
      const credential = await accounts.credential(request.user.id, app)
      if (credential === null) return problem(409, "Connect your own GitHub account first")
      try {
        await installations.confirm(app, id, request.person, credential)
      } catch (error) {
        if (error instanceof InstallationRefused) return problem(403, error.message)
        throw error
      }
      return json({ confirmed: true })
    }),
  )

  host.http.route(
    "DELETE",
    "/apps/:app/installations/:installation",
    admin(async (request) => {
      const app = await appParam(request)
      const id = Number(request.params.installation)
      if (app === null || !Number.isSafeInteger(id)) return problem(404, "No such installation")
      await installations.remove(app, id, request.person)
      return new Response(null, { status: 204 })
    }),
  )

  /** Forgets an app here, with its keys; GitHub keeps the registration until someone deletes it there. */
  host.http.route(
    "DELETE",
    "/apps/:app",
    admin(async (request) => {
      const app = await appParam(request)
      if (app === null) return problem(404, "No such app")
      for (const installation of await apps.installations(app.id)) {
        await installations.remove(app, installation.id, request.person)
      }
      const linked = await host.db.query<{ user_id: string }>(
        "select user_id from accounts where app = $1",
        [app.id],
      )
      for (const { user_id } of linked) await accounts.disconnect(user_id, app)
      for (const name of ["pem", "client_secret", "webhook_secret"] as const)
        await host.secrets.delete(`app.${app.id}.${name}`)
      await host.db.query("delete from apps where id = $1", [app.id])
      apps.forget(app.id)
      await host.trail.record({
        action: "app.removed",
        as: request.person,
        details: { host: app.host, app: app.slug },
      })
      return new Response(null, { status: 204 })
    }),
  )

  // --- A person's own account -------------------------------------------------------------------

  host.http.route("GET", "/me", async (request) => {
    const linked = await accounts.of(request.user.id)
    const list = await apps.list()
    const mayConnect = await policy.mayConnect(request.user)
    return json({
      mayConnect,
      // An app's id is in its webhook address: only people who may connect learn it.
      apps: mayConnect
        ? list.map((app) => ({ id: app.id, host: app.host, owner: app.ownerLogin }))
        : [],
      accounts: linked.map((account) => ({
        app: account.app,
        host: list.find((app) => app.id === account.app)?.host ?? null,
        login: account.login,
        connectedAt: account.connectedAt.toISOString(),
      })),
    })
  })

  host.http.route("POST", "/connect", async (request) => {
    if (!(await policy.mayConnect(request.user)))
      return problem(403, "You may not connect a GitHub account here")
    const input = await body(request.request)
    const app = await apps.get(String(input.app ?? ""))
    return app === null ? problem(404, "No such app") : authorize(request, app, "connect")
  })

  /**
   * GitHub's redirect after a person authorized the app, or after an admin installed it (the app
   * asks for authorization during installation). The state must be this person's, from this
   * browser; the installation id GitHub's redirect names is checked with the person's own token.
   */
  host.http.route("GET", "/oauth/callback/:app", async (request) => {
    const state = await states.consume(
      request.request,
      request.query.get("state"),
      request.user.id,
      ["connect", "install"],
    )
    const page = state?.purpose === "install" ? "/" : "/connect"
    const code = request.query.get("code") ?? ""
    if (
      state === null ||
      state.app !== request.params.app ||
      (state.purpose === "connect" && state.verifier === null)
    ) {
      return toPage(host, page, { error: "state" })
    }
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(code))
      return toPage(host, page, { error: request.query.get("error") ?? "code" })
    const app = await apps.get(state.app ?? "")
    if (app === null) return toPage(host, page, { error: "app" })
    if (!(await policy.mayConnect(request.user)) && state.purpose === "connect")
      return toPage(host, page, { error: "forbidden" })
    let credential
    try {
      ;({ credential } = await accounts.connect(
        request.user.id,
        app,
        code,
        state.verifier,
        callbackOf(app.id),
      ))
    } catch (error) {
      if (error instanceof AccountTaken) return toPage(host, page, { error: "taken" })
      host.log.warn("Connecting a GitHub account failed", { error: String(error) })
      return toPage(host, page, { error: "github" })
    }
    await host.trail.record({
      action: "account.connected",
      as: request.person,
      details: { host: app.host },
    })
    const installation = Number(request.query.get("installation_id"))
    if (state.purpose !== "install" || !Number.isSafeInteger(installation) || installation <= 0) {
      return toPage(host, page, { connected: app.id })
    }
    if (!(await manager(request))) return toPage(host, page, { error: "forbidden" })
    try {
      await installations.confirm(app, installation, request.person, credential)
    } catch (error) {
      if (error instanceof InstallationRefused) return toPage(host, page, { error: "installation" })
      throw error
    }
    return toPage(host, page, { installed: String(installation) })
  })

  host.http.route("DELETE", "/accounts/:app", async (request) => {
    const app = await appParam(request)
    if (app === null || (await accounts.get(request.user.id, app.id)) === null)
      return problem(404, "Not connected")
    await accounts.disconnect(request.user.id, app)
    await host.trail.record({
      action: "account.disconnected",
      as: request.person,
      details: { host: app.host },
    })
    return new Response(null, { status: 204 })
  })
}
