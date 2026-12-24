/**
 * Component routes, plain HTTP because their requests and responses belong to the component:
 *
 *   /api/components/<id>/…          the component's routes, for signed-in members
 *   /hooks/<id>/…                   its hooks: no session and no origin check (it verifies callers)
 *   GET /components/<id>/<v>/<file> its web bundle and stylesheet, for signed-in members
 *   POST /api/admin/components/upload  an uploaded package (multipart `file`, `password`, `totpCode`)
 */
import * as components from "@audit/application/components/commands"
import { COMPONENT_MAX_PACKED_BYTES } from "@audit/domain/components/schema"
import { CurrentActor } from "@audit/domain/actor"
import { Forbidden } from "@audit/domain/errors"
import { Effect, type ManagedRuntime } from "effect"
import type { Context, Hono } from "hono"
import { withReauthLimit } from "../api/components.ts"
import { MULTIPART_OVERHEAD_BYTES } from "../body.ts"
import type { AppEnv } from "../env.ts"
import type { ServerServices } from "../services.ts"
import { json, route, stageForm, stagedFile } from "./files.ts"

export interface ComponentAsset {
  readonly body: Blob
  readonly contentType: string
}

/** What the HTTP app needs of the running components. */
export interface ComponentHttp {
  /** `undefined` when the component is not running or has no such route. */
  readonly route: (
    id: string,
    path: string,
    request: Request,
    userId: string,
  ) => Promise<Response | undefined>
  readonly hook: (id: string, path: string, request: Request) => Promise<Response | undefined>
  readonly asset: (id: string, version: string, file: string) => ComponentAsset | undefined
  /** CSP sources and Permissions-Policy features the running components add. */
  readonly headers: () => {
    readonly csp: Readonly<Record<string, ReadonlyArray<string>>>
    readonly permissionsPolicy: ReadonlyArray<string>
  }
}

const notFound = () => new Response(null, { status: 404 })

/** The path below `<prefix>/<id>`, `/` at least. */
const restOf = (c: Context<AppEnv>, prefix: string, id: string) =>
  c.req.path.slice(`${prefix}/${id}`.length) || "/"

const upload = (c: Context<AppEnv>) =>
  Effect.gen(function* () {
    // Before the body is read: only the owner, and only where uploads are on.
    yield* components.requireUploads
    const form = yield* stageForm(
      c,
      COMPONENT_MAX_PACKED_BYTES + MULTIPART_OVERHEAD_BYTES,
      "The package is larger than 25 MB",
    )
    const file = yield* stagedFile(form)
    const password = form.fields.get("password")
    const totpCode = form.fields.get("totpCode")
    const installed = yield* components.installUpload(file.content, {
      ...(password === undefined ? {} : { password }),
      ...(totpCode === undefined || !/^\d{6}$/.test(totpCode) ? {} : { totpCode }),
    })
    return json(installed, 200)
  }).pipe(Effect.scoped, withReauthLimit)

export const componentRoutes = (
  app: Hono<AppEnv>,
  runtime: ManagedRuntime.ManagedRuntime<ServerServices, unknown>,
  http: ComponentHttp,
): void => {
  app.post("/api/admin/components/upload", (c) =>
    route(runtime, c, "http POST /api/admin/components/upload", upload(c)),
  )
  app.all("/api/components/:id/*", (c) =>
    route(
      runtime,
      c,
      "http /api/components/:id/*",
      Effect.gen(function* () {
        const actor = yield* CurrentActor
        if (actor._tag !== "user") {
          return yield* new Forbidden({ action: "components.use", message: "Only people" })
        }
        const id = c.req.param("id")
        const response = yield* Effect.promise(() =>
          http.route(id, restOf(c, "/api/components", id), c.req.raw, actor.userId),
        )
        return response ?? notFound()
      }),
    ),
  )
  app.all("/hooks/:id/*", async (c) => {
    const id = c.req.param("id")
    return (await http.hook(id, restOf(c, "/hooks", id), c.req.raw)) ?? notFound()
  })
  app.get("/components/:id/:version/:file{.+}", (c) =>
    route(
      runtime,
      c,
      "http GET /components/:id/:version/:file",
      Effect.sync(() => {
        const asset = http.asset(c.req.param("id"), c.req.param("version"), c.req.param("file"))
        if (asset === undefined) return notFound()
        return new Response(asset.body, {
          headers: {
            "content-type": asset.contentType,
            "x-content-type-options": "nosniff",
            // The URL names the version: its content never changes.
            "cache-control": "private, max-age=31536000, immutable",
          },
        })
      }),
    ),
  )
}
