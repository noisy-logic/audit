/**
 * The one process: builds the runtimes, wires the Hono app (see `presentation/http/app.ts` for the
 * routes) and serves it with `Bun.serve`, which also dispatches WebSocket events.
 */
import { assertPasswordAllowed } from "@audit/application/admin/passwords"
import { CLIENT_IP_HEADER } from "@audit/application/auth/cookies"
import { type AuthProvider, AuthProviders } from "@audit/application/auth/provider"
import {
  PASSWORD_RESET_BUCKET,
  SECOND_FACTOR_BUCKET,
  SIGN_IN_BUCKET,
  SignInGuard,
} from "@audit/application/auth/sign-in"
import { REAUTH_BUCKET } from "@audit/application/auth/reauth"
import { MAX_DOC_STATE_BYTES } from "@audit/application/docs/content"
import { LiveDocuments } from "@audit/application/docs/live-documents"
import { sendResetPasswordEmail } from "@audit/application/notifications/account-mail"
import { trailChainer } from "@audit/application/trail-chain"
import { loadTrailKey } from "@audit/application/trail"
import type { AppConfigShape } from "@audit/application/shared/config"
import { migrateDatabase, migrationStatus } from "@audit/infrastructure/database"
import { ensureAppLogin } from "@audit/infrastructure/app-login"
import type { ServerWebSocket } from "bun"
import { Effect, Fiber, Layer, ManagedRuntime } from "effect"
import { makeBuiltinProvider } from "@audit/infrastructure/auth/builtin"
import { makeAuthCipher } from "@audit/infrastructure/auth/cipher"
import { providerHttpLayer } from "@audit/infrastructure/auth/provider-http"
import { setupLinkFileLayer } from "@audit/infrastructure/setup-link-file"
import { type CollabSocketData, createCollab } from "./presentation/collab/collab.ts"
import { makeInfrastructureLayer } from "./composition/layers.ts"
import { jobWorkersLayer } from "./presentation/jobs/workers.ts"
import { Presence } from "@audit/application/realtime/presence"
import { createHttpApp } from "./presentation/http/app.ts"
import { MAX_REQUEST_BODY_BYTES, stagingDir, sweepStaging } from "./presentation/http/body.ts"
import { rpcLayer, RpcUpgrade } from "./presentation/realtime/rpc.ts"
import { adoptions } from "./adoptions.ts"
import { adoptBundledComponents } from "@audit/application/components/adoption"
import { type RpcSocketData, rpcSocketHandlers } from "./presentation/realtime/websocket.ts"
import type { SocketData } from "./presentation/socket-data.ts"
import { rateLimiterLayer } from "@audit/infrastructure/rate-limit/in-memory"
import { Realtime } from "@audit/application/realtime/realtime"
import { sessionsLayer } from "@audit/application/identity/sessions"
import { SetupToken } from "@audit/application/identity/setup-token"
import {
  createSocketTracker,
  rightsSnapshot,
  trackAccess,
  recheckSession,
  sessionAccessChange,
  resolveSession,
} from "./presentation/realtime/socket-tracker.ts"
import { makeTrailWriter } from "./composition/trail-writer.ts"
import { AuthStore } from "@audit/application/auth/ports"
import { startComponents } from "@audit/application/components/commands"
import { LINK_RATE_BUCKETS } from "@audit/application/components/links"
import {
  ComponentGateway,
  type ComponentLimits,
  type ComponentRuntimeOptions,
  componentRuntimeLayer,
} from "@audit/infrastructure/components/runtime"
import pkg from "../package.json" with { type: "json" }

const isRpcSocket = (ws: ServerWebSocket<SocketData>): ws is ServerWebSocket<RpcSocketData> =>
  ws.data.kind === "rpc"

const isCollabSocket = (ws: ServerWebSocket<SocketData>): ws is ServerWebSocket<CollabSocketData> =>
  ws.data.kind === "collab"

export interface RunningServer {
  readonly server: Bun.Server<SocketData>
  /** Settles once the enabled components have started or failed; the server does not wait. */
  readonly componentsStarted: Promise<void>
  readonly stop: () => Promise<void>
}

export interface ServerOptions {
  /**
   * How long `stop` waits for open requests before closing every connection. Bun's graceful stop
   * never resolves while a client holds a request open (one stalled mid-body, or one answered
   * before its body was read), so it must not be awaited unbounded.
   */
  readonly gracefulStopMs?: number
  /** Time limits for calls into components; tests shorten them. */
  readonly componentLimits?: Partial<ComponentLimits>
  /** How durable component events are leased and retried; tests shorten it. */
  readonly componentDelivery?: ComponentRuntimeOptions["delivery"]
  /** Sign-in providers registered beside the built-in one before the server listens. */
  readonly authProviders?: ReadonlyArray<AuthProvider>
  /** How often open sockets and streams are checked again (60 s); tests shorten it. */
  readonly accessSweepMs?: number
}

/** Staged upload files untouched this long belong to no running upload. */
const STALE_STAGING_MS = 60 * 60 * 1000

export const startServer = async (
  config: AppConfigShape,
  {
    gracefulStopMs = 10_000,
    componentLimits,
    componentDelivery,
    authProviders = [],
    accessSweepMs,
  }: ServerOptions = {},
): Promise<RunningServer> => {
  await Effect.runPromise(migrateDatabase(config.databaseMigratorUrl))
  await Effect.runPromise(
    ensureAppLogin({ url: config.databaseUrl, migratorUrl: config.databaseMigratorUrl }),
  )
  // Staged uploads a crash or kill left behind; an upload still being written is never this old.
  await sweepStaging(stagingDir(config.dataDir), STALE_STAGING_MS)

  const infrastructure = makeInfrastructureLayer(config)
  const runtime = ManagedRuntime.make(infrastructure)
  // Features whose component takes over their data: after the migrations, before anyone connects.
  await runtime.runPromise(adoptBundledComponents(adoptions, pkg.version))
  // Refuse to start under a secret that cannot open the trail key: every audit write needs it.
  await runtime.runPromise(loadTrailKey)
  // Accounts an older instance created after the upgrade (an invite accepted there) have no
  // built-in link yet; without one they could not sign in here.
  await runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* AuthStore).backfillBuiltinLinks()
    }),
  )
  // Chains the audit trail as commands commit; stopped with the server, before the runtime goes.
  const chainer = runtime.runFork(Effect.scoped(trailChainer))

  // The built-in sign-in provider; the active one is chosen in the database (`auth_state`).
  const builtin = makeBuiltinProvider({
    config,
    clientIpHeader: CLIENT_IP_HEADER,
    cipher: makeAuthCipher(config.secretKey),
    checkPassword: (password) =>
      runtime.runPromise(
        assertPasswordAllowed(password).pipe(
          Effect.as<string | null>(null),
          Effect.catch((error) => Effect.succeed(error.message)),
        ),
      ),
    trail: makeTrailWriter(runtime),
    // Sent in the background: a mail failure (or the time the mail server takes) must not change
    // the answer, which would tell which addresses have accounts. Not queued as a job, so the
    // reset link (a bearer token) is never stored in plain text.
    sendResetPassword: async (input) => {
      runtime.runFork(
        sendResetPasswordEmail(input).pipe(
          Effect.catchCause((cause) => Effect.logError("Password reset mail failed", cause)),
        ),
      )
    },
  })

  // One registry for every runtime below (they share the memo map), filled before the server
  // listens; provider components register into it the same way.
  const providers = AuthProviders.layer({ recoveryMode: config.authRecovery })
  const providerHttp = providerHttpLayer({ allowPrivate: config.authAllowPrivateUrls })
  const sessions = sessionsLayer.pipe(Layer.provideMerge(providers))

  // Shares the memo map so Db, Authz and EventBus are the same instances as in `runtime`.
  const collabRuntime = ManagedRuntime.make(sessions.pipe(Layer.provideMerge(infrastructure)), {
    memoMap: runtime.memoMap,
  })
  const tracker = createSocketTracker(collabRuntime, accessSweepMs)
  const collab = createCollab({ runtime: collabRuntime, tracker })

  // Compaction reads the collaboration server's open docs, and resolving links updates them live;
  // the jobs and handlers see them through the layer.
  const liveDocuments = Layer.succeed(LiveDocuments, {
    isOpen: (docId) => collab.isOpen(docId),
    updateLinks: (docId, edit, actor) =>
      Effect.promise(() => collab.updateLinks(docId, edit, actor)).pipe(
        Effect.catchCause((cause) => Effect.logError("live link update failed", cause)),
      ),
    flush: (docId) =>
      Effect.promise(() => collab.flush(docId)).pipe(
        Effect.catchCause((cause) => Effect.logError("live doc flush failed", cause)),
      ),
  })

  const serverLayer = Layer.mergeAll(
    sessions,
    SetupToken.layer.pipe(Layer.provide(setupLinkFileLayer)),
    rateLimiterLayer({
      join: { max: 20, windowMs: 10 * 60_000 },
      signup: { max: 10, windowMs: 60 * 60_000 },
      // Refused reauthentications, per signed-in person.
      [REAUTH_BUCKET]: { max: 10, windowMs: 15 * 60_000 },
      // Per client address, for every provider. Generous enough for a team behind one office
      // address; guessing one account's password is stopped by the per-account lockout.
      [SIGN_IN_BUCKET]: { max: config.signInPerIpPerMinute, windowMs: 60_000 },
      [SECOND_FACTOR_BUCKET]: { max: 5, windowMs: 60_000 },
      [PASSWORD_RESET_BUCKET]: { max: 5, windowMs: 60_000 },
      ...LINK_RATE_BUCKETS,
    }),
    SignInGuard.layer,
    providerHttp,
    Presence.layer,
    Realtime.layer,
    jobWorkersLayer,
    // Provider components register into the same registry as the built-in provider.
    componentRuntimeLayer({
      version: pkg.version,
      ...(componentLimits === undefined ? {} : { limits: componentLimits }),
      ...(componentDelivery === undefined ? {} : { delivery: componentDelivery }),
    }).pipe(Layer.provide(Layer.merge(providers, providerHttp))),
  ).pipe(Layer.provideMerge(liveDocuments), Layer.provideMerge(infrastructure))

  const serverRuntime = ManagedRuntime.make(rpcLayer.pipe(Layer.provideMerge(serverLayer)), {
    memoMap: runtime.memoMap,
  })
  await serverRuntime.runPromise(
    Effect.flatMap(Effect.service(AuthProviders), (registry) =>
      Effect.forEach([builtin.provider, ...authProviders], registry.register, { discard: true }),
    ),
  )
  const upgrade = await serverRuntime.runPromise(Effect.service(RpcUpgrade))
  const components = await serverRuntime.runPromise(Effect.service(ComponentGateway))
  await collab.start()
  await tracker.start()

  const app = createHttpApp({
    runtime: serverRuntime,
    config,
    collab,
    rpc: { upgrade },
    checkReady: () =>
      runtime.runPromise(migrationStatus).then(
        (status) => status.ready,
        () => false,
      ),
    components: {
      route: components.route,
      hook: components.hook,
      alias: components.alias,
      asset: components.asset,
      headers: components.headers,
      access: (userId, request) => trackAccess(tracker, collabRuntime, userId, request),
    },
  })

  /**
   * Tracks an RPC socket for the access sweep once its session resolves. Its presence scopes were
   * authorised once, at join, so it also keeps the rights it started under: a role change whose
   * notice was lost closes it at the reconnect of the instance signals or at the next sweep, and
   * the client joins again under its new rights.
   */
  const trackRpc = async (ws: ServerWebSocket<RpcSocketData>) => {
    const session = await resolveSession(collabRuntime, ws.data.headers)
    if (session._tag === "None" || ws.data.closed === true) return
    const userId = session.value.actor.userId
    const sameRights = rightsSnapshot(collabRuntime, userId)
    ws.data.untrack = tracker.track({
      userId,
      close: (code, reason) => ws.close(code, reason),
      stillAllowed: async () => {
        const current = await recheckSession(collabRuntime, ws.data.headers)
        return (
          current._tag === "Some" &&
          current.value.actor.userId === userId &&
          !current.value.twoFactorRequired &&
          (await sameRights())
        )
      },
      recheckOn: sessionAccessChange,
    })
  }

  // Boot components (auth providers) start before anyone can sign in.
  await serverRuntime.runPromise(startComponents("boot"))

  const server: Bun.Server<SocketData> = Bun.serve<SocketData>({
    port: config.port,
    // Seconds an idle keep-alive connection stays open. Longer than common reverse-proxy upstream
    // idle timeouts (Traefik 90 s, nginx 60 s), so the proxy closes first; if the app closed first,
    // a request racing the close would fail (a POST becomes a 502 at the proxy).
    idleTimeout: 120,
    // Bun's default (128 MiB) would refuse uploads a workspace may allow; routes stream the body
    // and enforce their own limits, so this is only the outer bound.
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    fetch: (request, bunServer) => app.fetch(request, { server: bunServer }),
    websocket: {
      // One message carries at most a whole doc's Yjs state (a first sync) plus its framing; RPC
      // messages are far smaller. A larger message closes the socket (1009) before it is buffered.
      maxPayloadLength: MAX_DOC_STATE_BYTES + 64 * 1024,
      open(ws) {
        if (isCollabSocket(ws)) collab.open(ws)
        else if (isRpcSocket(ws)) {
          rpcSocketHandlers.open(ws)
          void trackRpc(ws)
        }
      },
      message(ws, message) {
        if (isCollabSocket(ws)) collab.message(ws, message)
        else if (isRpcSocket(ws)) rpcSocketHandlers.message(ws, message)
      },
      close(ws, code, reason) {
        if (isCollabSocket(ws)) collab.close(ws, code, reason)
        else if (isRpcSocket(ws)) {
          ws.data.closed = true
          ws.data.untrack?.()
          rpcSocketHandlers.close(ws, code, reason)
        }
      },
    },
  })

  // Components start once the server listens, so `/readyz` never waits on a slow or hung one.
  const componentsStarted = serverRuntime
    .runPromise(startComponents("ready"))
    .catch(() => undefined)

  return {
    server,
    componentsStarted,
    stop: async () => {
      // In order: stop accepting connections (in-flight requests finish); land collab stores while
      // their runtime is alive; then drop what remains (open RPC sockets) before the services
      // underneath go away. A failing step must not skip the rest, so the first error is rethrown
      // only after every step ran.
      const steps: ReadonlyArray<() => Promise<unknown>> = [
        () => Promise.race([server.stop(false), Bun.sleep(gracefulStopMs)]),
        () => collab.shutdown(),
        () => tracker.stop(),
        () => server.stop(true),
        () => Promise.race([componentsStarted, Bun.sleep(gracefulStopMs)]),
        () => serverRuntime.dispose(),
        () => collabRuntime.dispose(),
        () => runtime.runPromise(Fiber.interrupt(chainer)),
        () => runtime.dispose(),
        () => builtin.close(),
      ]
      let failure: { readonly error: unknown } | undefined
      for (const step of steps) {
        try {
          await step()
        } catch (error) {
          failure ??= { error }
        }
      }
      if (failure !== undefined) throw failure.error
    },
  }
}
