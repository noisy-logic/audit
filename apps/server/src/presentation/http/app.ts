/**
 * Every HTTP route of the process, in matching order:
 *
 *   /api/auth/*  → Better Auth
 *   /collab      → Hocuspocus co-editing over WebSocket
 *   /rpc         → Effect RPC over WebSocket
 *   /api/*       → the AuditApi contract, uploads and exports
 *   /api/components/<id>/*, /hooks/<id>/*, /components/<id>/<version>/<file> → components
 *   /files/*, /ical/*, /healthz, /readyz
 *   /*           → the built SPA
 */
import { Realtime } from "@audit/application/realtime/realtime"
import { Cause, Effect, type ManagedRuntime } from "effect"
import { Hono } from "hono"
import { TrieRouter } from "hono/router/trie-router"
import { type RpcUpgrade, rpcRoute } from "../realtime/rpc.ts"
import { apiHandlers } from "./api/index.ts"
import { mountApi } from "./contract/mount.ts"
import type { AppEnv } from "./env.ts"
import { accessLog } from "./middleware/access-log.ts"
import { clientIp, sessionHeaders } from "./middleware/client-ip.ts"
import { compression } from "./middleware/compression.ts"
import { originGuard } from "./middleware/origin.ts"
import { requestId } from "./middleware/request-id.ts"
import { securityHeaders } from "./middleware/security-headers.ts"
import { fileRoutes } from "./routes/files.ts"
import { linkRoutes } from "./routes/links.ts"
import { vaultRoutes } from "./routes/vault.ts"
import { type ComponentHttp, componentRoutes } from "./routes/components.ts"
import { healthRoutes } from "./routes/health.ts"
import { icalRoutes } from "./routes/ical.ts"
import { openApiRoute } from "./routes/openapi.ts"
import { staticRoutes } from "./routes/static.ts"
import type { ServerServices } from "./services.ts"

export interface HttpAppDeps {
  readonly runtime: ManagedRuntime.ManagedRuntime<ServerServices | RpcUpgrade, unknown>
  readonly config: {
    readonly url: URL
    readonly hsts: boolean
    readonly trustProxy: boolean
    readonly trustProxyHops: number
    readonly webDist: string
  }
  /** Better Auth's request handler. */
  readonly authHandler: (request: Request) => Promise<Response>
  readonly collab: {
    handleUpgrade(request: Request, server: Bun.Server<unknown>, session: Headers): boolean
  }
  readonly rpc: { readonly upgrade: RpcUpgrade["Service"] }
  /** Whether the database schema is current; an error counts as not ready. */
  readonly checkReady: () => Promise<boolean>
  /** The running components' routes, hooks, files and header additions. */
  readonly components: ComponentHttp
}

/** `<connection id>:<sequence>` on every API response; see the middleware below. */
export const REALTIME_POSITION_HEADER = "x-realtime-position"

export const createHttpApp = (deps: HttpAppDeps): Hono<AppEnv> => {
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
    // Not Better Auth's, nor components' own routes: no live query reads them.
    if (c.req.path.startsWith("/api/auth/") || c.req.path.startsWith("/api/components/")) {
      return next()
    }
    const { connectionId, seq } = position()
    await next()
    if (c.var.signedIn === true)
      c.res.headers.set(REALTIME_POSITION_HEADER, `${connectionId}:${seq}`)
  })
  app.on(["GET", "POST"], "/api/auth/*", (c) =>
    deps.authHandler(
      new Request(c.req.raw, { headers: sessionHeaders(c.req.raw.headers, c.var.clientIp) }),
    ),
  )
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
  openApiRoute(app)
  fileRoutes(app, deps.runtime)
  linkRoutes(app, deps.runtime)
  vaultRoutes(app, deps.runtime)
  mountApi<ServerServices>(app, deps.runtime, apiHandlers)
  componentRoutes(app, deps.runtime, deps.components)
  icalRoutes(app, deps.runtime)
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
