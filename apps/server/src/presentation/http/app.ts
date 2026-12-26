/**
 * Every HTTP route of the process, in matching order:
 *
 *   /collab      → Hocuspocus co-editing over WebSocket
 *   /rpc         → Effect RPC over WebSocket
 *   /api/*       → the AuditApi contract (sign-in included), uploads and exports
 *   /api/auth/redirect/callback/<tag>, /api/auth/recover/<token>, /api/auth/<provider>/* → sign-in
 *   /api/components/<id>/*, /hooks/<id>/*, /components/<id>/<version>/<file> → components
 *   built-in features' APIs (as `/api/*`) and public routes
 *   /files/*, /healthz, /readyz
 *   /*           → the built SPA
 */
import { Realtime } from "@audit/application/realtime/realtime"
import { Cause, Effect, type ManagedRuntime } from "effect"
import { Hono } from "hono"
import { TrieRouter } from "hono/router/trie-router"
import { type RpcUpgrade, rpcRoute } from "../realtime/rpc.ts"
import { AuditApi } from "@audit/contracts/api"
import { apiHandlers } from "./api/index.ts"
import { type MountedApi, mountedApi } from "./contract/handlers.ts"
import { mountApi } from "./contract/mount.ts"
import type { AppEnv } from "./env.ts"
import { accessLog } from "./middleware/access-log.ts"
import { clientIp, sessionHeaders } from "./middleware/client-ip.ts"
import { compression } from "./middleware/compression.ts"
import { originGuard } from "./middleware/origin.ts"
import { requestId } from "./middleware/request-id.ts"
import { securityHeaders } from "./middleware/security-headers.ts"
import { authRoutes } from "./routes/auth.ts"
import { fileRoutes } from "./routes/files.ts"
import { linkRoutes } from "./routes/links.ts"
import { vaultRoutes } from "./routes/vault.ts"
import { type ComponentHttp, componentRoutes } from "./routes/components.ts"
import { healthRoutes } from "./routes/health.ts"
import { openApiRoute } from "./routes/openapi.ts"
import { staticRoutes } from "./routes/static.ts"
import type { ServerServices } from "./services.ts"

/**
 * `F`: the services of the built-in features whose APIs it serves, which the runtime provides
 * besides core's (`ServerServices`).
 */
export interface HttpAppDeps<F = never> {
  readonly runtime: ManagedRuntime.ManagedRuntime<ServerServices | F | RpcUpgrade, unknown>
  readonly config: {
    readonly url: URL
    readonly hsts: boolean
    readonly trustProxy: boolean
    readonly trustProxyHops: number
    readonly webDist: string
  }
  readonly collab: {
    handleUpgrade(request: Request, server: Bun.Server<unknown>, session: Headers): boolean
  }
  readonly rpc: { readonly upgrade: RpcUpgrade["Service"] }
  /** Whether the database schema is current; an error counts as not ready. */
  readonly checkReady: () => Promise<boolean>
  /** The running components' routes, hooks, files and header additions. */
  readonly components: ComponentHttp
  /** What built-in features serve: their APIs, their public routes and the OpenAPI document. */
  readonly features: FeatureHttp<ServerServices | F>
}

export interface FeatureHttp<R> {
  readonly apis: ReadonlyArray<MountedApi<R>>
  /** Routes outside the API, such as a feed address; served after components'. */
  readonly routes: ReadonlyArray<
    (app: Hono<AppEnv>, runtime: ManagedRuntime.ManagedRuntime<R, unknown>) => void
  >
  /** Core's API with every feature's, as one document. */
  readonly openApi: object
}

/** `<connection id>:<sequence>` on every API response; see the middleware below. */
export const REALTIME_POSITION_HEADER = "x-realtime-position"

export const createHttpApp = <F>(deps: HttpAppDeps<F>): Hono<AppEnv> => {
  const app = new Hono<AppEnv>()
  app.use(
    requestId,
    securityHeaders({
      url: deps.config.url,
      hsts: deps.config.hsts,
      additions: deps.components.headers,
    }),
    originGuard(deps.config.url.origin),
    clientIp({ trustProxy: deps.config.trustProxy, trustProxyHops: deps.config.trustProxyHops }),
    accessLog(deps.runtime),
    compression,
  )

  // Where the realtime sequence stood when the request started: the client resumes its first
  // subscription from the oldest one it holds data from, so events between a read and the
  // socket opening are replayed instead of every live query being fetched again. Only answers
  // read with a session carry it: anyone else could watch how busy the workspace is.
  let position: Realtime["Service"]["position"] | undefined
  app.use("/api/*", async (c, next) => {
    position ??= (
      await deps.runtime.runPromise(
        Effect.gen(function* () {
          return yield* Realtime
        }),
      )
    ).position
    // Not sign-in's, nor components' own routes: no live query reads them.
    if (c.req.path.startsWith("/api/auth/") || c.req.path.startsWith("/api/components/")) {
      return next()
    }
    const { connectionId, seq } = position()
    await next()
    if (c.var.signedIn === true)
      c.res.headers.set(REALTIME_POSITION_HEADER, `${connectionId}:${seq}`)
  })
  app.get("/collab", (c) =>
    // Bun ignores the response once the socket is upgraded.
    deps.collab.handleUpgrade(
      c.req.raw,
      c.env.server,
      sessionHeaders(c.req.raw.headers, c.var.clientIp),
    )
      ? new Response(null)
      : c.text("Unauthorized", 401),
  )
  rpcRoute(app, deps.runtime, deps.rpc.upgrade)
  openApiRoute(app, deps.features.openApi)
  fileRoutes(app, deps.runtime)
  linkRoutes(app, deps.runtime)
  vaultRoutes(app, deps.runtime)
  mountApi<ServerServices>(app, deps.runtime, mountedApi(AuditApi, apiHandlers))
  for (const api of deps.features.apis) mountApi<ServerServices | F>(app, deps.runtime, api)
  // After the contracts: their `/api/auth/…` routes win over a provider's pages.
  authRoutes(app, deps.runtime)
  componentRoutes(app, deps.runtime, deps.components)
  for (const routes of deps.features.routes) routes(app, deps.runtime)
  healthRoutes(app, deps.checkReady)
  const allowed = allowedMethods(app)
  app.all("/api/*", (c) => {
    const methods = allowed(c.req.path)
    return methods.length === 0
      ? new Response(null, { status: 404 })
      : new Response(null, { status: 405, headers: { allow: methods.join(", ") } })
  })
  staticRoutes(app, deps.config.webDist)
  app.onError((error, c) => {
    deps.runtime.runFork(
      Effect.logError("Unhandled HTTP failure", Cause.pretty(Cause.die(error))).pipe(
        Effect.annotateLogs({ requestId: c.var.requestId }),
      ),
    )
    return new Response(null, { status: 500 })
  })
  return app
}

/**
 * The methods the `/api` routes registered so far answer for a path, for the 405 a known path
 * called with another method gets. A GET route also answers HEAD.
 */
const allowedMethods = (app: Hono<AppEnv>): ((path: string) => ReadonlyArray<string>) => {
  const router = new TrieRouter<string>()
  for (const route of app.routes) {
    if (route.method !== "ALL" && route.path.startsWith("/api/")) {
      router.add("PROBE", route.path, route.method)
    }
  }
  return (path) => {
    const methods = new Set(router.match("PROBE", path)[0].map(([method]) => method))
    if (methods.has("GET")) methods.add("HEAD")
    return [...methods].toSorted()
  }
}
