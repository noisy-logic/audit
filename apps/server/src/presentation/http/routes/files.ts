/**
 * File routes. Uploads are multipart, which HttpApi does not carry, so they are plain routes. Every
 * route resolves the session, then calls a command or query, as the contract routes do. Uploads
 * check permission before reading the body, then stream the file to a staging file on disk.
 */
import * as adminCommands from "@audit/application/admin/commands"
import { authorizeUpload, uploadFile } from "@audit/application/files/commands"
import { isInlineMime } from "@audit/application/files/media"
import {
  fileLimits,
  type OpenedFile,
  openFile,
  openWorkspaceLogo,
} from "@audit/application/files/queries"
import { RequestMeta } from "@audit/application/request"
import { AppConfig } from "@audit/application/shared/config"
import { errorStatus } from "@audit/contracts/errors"
import { CurrentActor } from "@audit/domain/actor"
import {
  type AuthUnavailable,
  type Conflict,
  type Forbidden,
  NotFound,
  type RateLimited,
  Unauthorized,
  ValidationError,
} from "@audit/domain/errors"
import { EntityId, FileId } from "@audit/domain/ids"
import { Effect, type ManagedRuntime, Schema, Stream } from "effect"
import type { Context, Hono } from "hono"
import { CurrentSession, Sessions } from "@audit/application/identity/sessions"
import { requestMeta } from "../contract/authenticate.ts"
import type { AppEnv } from "../env.ts"
import { MULTIPART_OVERHEAD_BYTES, stagingDir } from "../body.ts"
import { sessionHeaders } from "../middleware/client-ip.ts"
import { type StagedForm, stageMultipart } from "../multipart.ts"
import { runResponse } from "../run.ts"
import type { ServerServices } from "../services.ts"

type RouteError =
  | AuthUnavailable
  | Conflict
  | Forbidden
  | NotFound
  | RateLimited
  | Unauthorized
  | ValidationError

export const json = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const errorResponse = (error: RouteError): Response =>
  json({ _tag: error._tag, message: error.message }, errorStatus[error._tag])

/**
 * Runs one route: resolves the session, provides the actor and client metadata, and answers domain
 * errors as JSON with their status. Without a session, `signedOut` may answer instead; when it
 * gives nothing the request is refused as any other signed out.
 */
export const route = <E extends RouteError>(
  runtime: ManagedRuntime.ManagedRuntime<ServerServices, unknown>,
  c: Context<AppEnv>,
  span: string,
  effect: Effect.Effect<Response, E, ServerServices | CurrentActor | CurrentSession>,
  signedOut?: Effect.Effect<Response | undefined, never, ServerServices>,
): Promise<Response> =>
  runResponse(
    runtime,
    c,
    span,
    Effect.gen(function* () {
      const sessions = yield* Sessions
      const attempt = yield* sessions
        .resolve(sessionHeaders(c.req.raw.headers, c.var.clientIp))
        .pipe(
          Effect.map((session) => ({ session, response: undefined })),
          Effect.catchTag("Unauthorized", (error) =>
            (signedOut ?? Effect.undefined).pipe(
              Effect.flatMap((response) =>
                response === undefined
                  ? Effect.fail(error)
                  : Effect.succeed({ session: undefined, response }),
              ),
            ),
          ),
        )
      if (attempt.session === undefined) return attempt.response
      const resolved = attempt.session
      if (resolved.twoFactorRequired) {
        return yield* new Unauthorized({ message: "two_factor_required" })
      }
      if (resolved.scope === "recovery") {
        return yield* new Unauthorized({ message: "recovery_session" })
      }
      return yield* effect.pipe(
        Effect.provideService(CurrentActor, resolved.actor),
        Effect.provideService(CurrentSession, {
          id: resolved.sessionId,
          scope: resolved.scope,
          twoFactorRequired: resolved.twoFactorRequired,
        }),
        Effect.provideService(RequestMeta, requestMeta(c)),
      )
    }).pipe(Effect.catch((error: RouteError) => Effect.succeed(errorResponse(error)))),
  )

/**
 * Stages a multipart body of at most `maxBytes` for the rest of the scope: the `file` part goes
 * to disk as it streams in, and is removed when the scope closes. The limit counts the bytes
 * received, so a chunked upload, which carries no `Content-Length`, cannot slip past it.
 */
export const stageForm = (c: Context<AppEnv>, maxBytes: number, tooLarge: string) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const config = yield* AppConfig
      const dir = stagingDir(config.dataDir)
      const staged = yield* Effect.promise(() => stageMultipart(c.req.raw, { maxBytes, dir }))
      if (staged === "too-large") {
        return yield* new ValidationError({ message: tooLarge, field: "file" })
      }
      if (staged === "malformed") {
        return yield* new ValidationError({ message: "Expected a multipart form", field: "body" })
      }
      return staged
    }),
    (staged) => Effect.promise(() => staged.discard()),
  )

/** The staged `file` part, as the lazily read content the commands take. */
export const stagedFile = (form: StagedForm) =>
  form.file === undefined
    ? Effect.fail(new ValidationError({ message: "Missing file", field: "file" }))
    : Effect.succeed({ name: form.file.name, content: Bun.file(form.file.path) })

const fileResponse = (
  opened: OpenedFile,
  variant: "original" | "thumbnail",
  cache = "private, max-age=3600",
) => {
  const inline = variant === "thumbnail" || isInlineMime(opened.mime)
  const fallback = opened.name.replace(/[^\x20-\x7e]|["\\]/g, "_")
  const disposition = [
    inline ? "inline" : "attachment",
    `filename="${fallback}"`,
    `filename*=UTF-8''${encodeURIComponent(opened.name)}`,
  ].join("; ")
  return new Response(opened.body, {
    headers: {
      "content-type": opened.mime,
      "content-disposition": disposition,
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
      "cache-control": cache,
    },
  })
}

/** `POST /api/files?parentId=<entity>` with the file in the multipart part `file`. */
const upload = (c: Context<AppEnv>) =>
  Effect.gen(function* () {
    const parentRaw = c.req.query("parentId")
    if (!Schema.is(EntityId)(parentRaw)) {
      return yield* new ValidationError({
        message: "Missing or invalid parentId",
        field: "parentId",
      })
    }
    // Before the body is read: a refused upload never streams its bytes.
    yield* authorizeUpload(parentRaw)
    const limits = yield* fileLimits
    const form = yield* stageForm(
      c,
      limits.uploadLimitBytes + MULTIPART_OVERHEAD_BYTES,
      "The file is larger than the upload limit",
    )
    const file = yield* stagedFile(form)
    const ref = yield* uploadFile.execute({ parentId: parentRaw, ...file })
    return json(ref, 201)
  }).pipe(Effect.scoped)

const uploadLogo = (c: Context<AppEnv>) =>
  Effect.gen(function* () {
    // Before the body is read: only admins may stream a logo in.
    yield* adminCommands.requireSettings()
    const form = yield* stageForm(
      c,
      adminCommands.LOGO_MAX_BYTES + MULTIPART_OVERHEAD_BYTES,
      "The logo is larger than 2 MB",
    )
    const ref = yield* adminCommands.uploadLogo.execute(yield* stagedFile(form))
    return json(ref, 200)
  }).pipe(Effect.scoped)

const download = (c: Context<AppEnv>, variant: "original" | "thumbnail") =>
  Effect.gen(function* () {
    const id = c.req.param("id") ?? ""
    const parsed = Schema.decodeUnknownOption(FileId)(id)
    if (parsed._tag === "None") return yield* new NotFound({ entity: "file", id })
    return fileResponse(yield* openFile(parsed.value, variant), variant)
  })

/**
 * The workspace logo for the signed-out pages. Asked again every time (`no-cache`), so a logo
 * replaced or removed goes away at once; any other id gets nothing here.
 */
const signedOutLogo = (c: Context<AppEnv>, variant: "original" | "thumbnail") =>
  Effect.gen(function* () {
    const parsed = Schema.decodeUnknownOption(FileId)(c.req.param("id") ?? "")
    if (parsed._tag === "None") return undefined
    const opened = yield* openWorkspaceLogo(parsed.value, variant)
    return opened === undefined ? undefined : fileResponse(opened, variant, "no-cache")
  })

/** Streams the workspace export; `Content-Length` is unknown, so the body is chunked. */
const workspaceExport = Effect.gen(function* () {
  yield* adminCommands.exportWorkspace.execute({})
  const body = yield* Stream.toReadableStreamEffect(yield* adminCommands.workspaceExport)
  return new Response(body, {
    headers: {
      "content-type": "application/x-ndjson",
      "content-disposition": 'attachment; filename="workspace-export.jsonl"',
      "cache-control": "no-store",
    },
  })
})

export const fileRoutes = (
  app: Hono<AppEnv>,
  runtime: ManagedRuntime.ManagedRuntime<ServerServices, unknown>,
): void => {
  app.post("/api/files", (c) => route(runtime, c, "http POST /api/files", upload(c)))
  app.post("/api/admin/branding/logo", (c) =>
    route(runtime, c, "http POST /api/admin/branding/logo", uploadLogo(c)),
  )
  app.post("/api/admin/export", (c) =>
    route(runtime, c, "http POST /api/admin/export", workspaceExport),
  )
  app.get("/files/:id", (c) =>
    route(runtime, c, "http GET /files/:id", download(c, "original"), signedOutLogo(c, "original")),
  )
  app.get("/files/:id/thumb", (c) =>
    route(
      runtime,
      c,
      "http GET /files/:id/thumb",
      download(c, "thumbnail"),
      signedOutLogo(c, "thumbnail"),
    ),
  )
}
