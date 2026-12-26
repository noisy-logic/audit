/**
 * Component routes, plain HTTP because their requests and responses belong to the component:
 *
 *   /api/components/<id>/…          the component's routes, for signed-in members
 *   /hooks/<id>/…                   its hooks: no session and no origin check (it verifies callers)
 *   a declared alias (GET)          the hook of the same path of the component that declared it
 *   GET /components/<id>/<sha256>/<file> its web bundle and stylesheet, for signed-in members
 *   POST /api/admin/components/upload/inspect  what an uploaded package asks for (multipart `file`)
 *   POST /api/admin/components/upload  an uploaded package (multipart `file`, `sha256`,
 *                                      `permissions` comma-separated; `Reauth-Proof` header)
 */
import * as components from "@audit/application/components/commands"
import { REAUTH_PROOF_HEADER } from "@audit/domain/auth/schema"
import { COMPONENT_MAX_PACKED_BYTES } from "@audit/domain/components/schema"
import { CurrentActor } from "@audit/domain/actor"
import { Forbidden } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Effect, type ManagedRuntime } from "effect"
import type { Context, Hono } from "hono"
import { MULTIPART_OVERHEAD_BYTES } from "../body.ts"
import type { AppEnv } from "../env.ts"
import {
  acceptedEncodings,
  appendVary,
  compress,
  type Encoding,
  isCompressibleType,
  MIN_COMPRESSED_BYTES,
} from "../middleware/compression.ts"
import type { ServerServices } from "../services.ts"
import type { RequestAccess } from "../../realtime/socket-tracker.ts"
import type { MemberRequestAccess } from "@audit/infrastructure/components/runtime"
import { json, route, stageForm, stagedFile } from "./files.ts"

export interface ComponentAsset {
  readonly body: Blob
  readonly contentType: string
}

/** What the HTTP app needs of the running components. */
export interface ComponentHttp {
  /**
   * `undefined` when the component is not running or has no such route. `access` is the person's
   * hold on the request; their handle ends with it.
   */
  readonly route: (
    id: string,
    path: string,
    request: Request,
    userId: string,
    access: MemberRequestAccess,
  ) => Promise<Response | undefined>
  readonly hook: (id: string, path: string, request: Request) => Promise<Response | undefined>
  /** A stable public path a running component declared as an alias; `undefined` when none. */
  readonly alias: (path: string, request: Request) => Promise<Response | undefined>
  /**
   * The person's hold on a member route's request, tracked before the handler runs: it ends with
   * the response, a streamed body included, or when their session, membership or role does
   * (`trackAccess`).
   */
  readonly access: (userId: UserId, request: Request) => RequestAccess
  /** By the package's hash, which the URL carries. */
  readonly asset: (id: string, sha256: string, file: string) => ComponentAsset | undefined
  /** CSP sources and Permissions-Policy features the running components add. */
  readonly headers: () => {
    readonly csp: Readonly<Record<string, ReadonlyArray<string>>>
    readonly permissionsPolicy: ReadonlyArray<string>
  }
}

const notFound = () => new Response(null, { status: 404 })

/**
 * Encoded component files by URL and encoding, compressed on first request and kept: the URL names
 * the package's hash, so the content never changes. Packages are few; a full table is dropped
 * whole rather than tracked per entry.
 */
const encodedAssets = new Map<string, Promise<Uint8Array>>()
const ENCODED_ASSETS_MAX = 256

const encodedAsset = (key: string, body: Blob, encoding: Encoding): Promise<Uint8Array> => {
  const cached = encodedAssets.get(key)
  if (cached !== undefined) return cached
  if (encodedAssets.size >= ENCODED_ASSETS_MAX) encodedAssets.clear()
  const encoded = body.bytes().then((bytes) => compress(bytes, encoding, "thorough"))
  // A failed read is not kept: the next request tries again.
  encoded.catch(() => encodedAssets.delete(key))
  encodedAssets.set(key, encoded)
  return encoded
}

const componentAsset = async (c: Context<AppEnv>, http: ComponentHttp): Promise<Response> => {
  const id = c.req.param("id") ?? ""
  const sha256 = c.req.param("sha256") ?? ""
  const file = c.req.param("file") ?? ""
  const asset = http.asset(id, sha256, file)
  if (asset === undefined) return notFound()
  const headers = new Headers({
    "content-type": asset.contentType,
    "x-content-type-options": "nosniff",
    // The URL names the package's hash: its content never changes.
    "cache-control": "private, max-age=31536000, immutable",
  })
  if (!isCompressibleType(asset.contentType) || asset.body.size < MIN_COMPRESSED_BYTES) {
    return new Response(asset.body, { headers })
  }
  appendVary(headers, "Accept-Encoding")
  const [encoding] = acceptedEncodings(c.req.header("accept-encoding"))
  // A range is served from the plain file, which Bun slices.
  if (encoding === undefined || c.req.header("range") !== undefined) {
    return new Response(asset.body, { headers })
  }
  const encoded = await encodedAsset(`${id}/${sha256}/${file}:${encoding}`, asset.body, encoding)
  headers.set("content-encoding", encoding)
  return new Response(encoded, { headers })
}

/** The path below `<prefix>/<id>`, `/` at least. */
const restOf = (c: Context<AppEnv>, prefix: string, id: string) =>
  c.req.path.slice(`${prefix}/${id}`.length) || "/"

/** The uploaded package and the form's other fields; only the owner, and only where uploads are on. */
const uploadedPackage = (c: Context<AppEnv>) =>
  Effect.gen(function* () {
    // Before the body is read.
    yield* components.requireUploads
    const form = yield* stageForm(
      c,
      COMPONENT_MAX_PACKED_BYTES + MULTIPART_OVERHEAD_BYTES,
      "The package is larger than 25 MB",
    )
    return { file: yield* stagedFile(form), fields: form.fields }
  })

const upload = (c: Context<AppEnv>) =>
  Effect.gen(function* () {
    const { file, fields } = yield* uploadedPackage(c)
    // Compared with the package once it is checked: one that is not what the owner reviewed, or
    // asks for more than they accepted, is refused there.
    const permissions = fields.get("permissions") ?? ""
    const installed = yield* components.installUpload(
      file.content,
      c.req.header(REAUTH_PROOF_HEADER),
      {
        sha256: fields.get("sha256") ?? "",
        permissions: permissions === "" ? [] : permissions.split(",").map((name) => name.trim()),
      },
    )
    return json(installed, 200)
  }).pipe(Effect.scoped)

const inspectUpload = (c: Context<AppEnv>) =>
  Effect.gen(function* () {
    const { file } = yield* uploadedPackage(c)
    return json(yield* components.inspectUpload(file.content), 200)
  }).pipe(Effect.scoped)

export const componentRoutes = (
  app: Hono<AppEnv>,
  runtime: ManagedRuntime.ManagedRuntime<ServerServices, unknown>,
  http: ComponentHttp,
): void => {
  app.post("/api/admin/components/upload/inspect", (c) =>
    route(runtime, c, "http POST /api/admin/components/upload/inspect", inspectUpload(c)),
  )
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
        const access = http.access(actor.userId, c.req.raw)
        const response = yield* Effect.promise(() =>
          http.route(id, restOf(c, "/api/components", id), c.req.raw, actor.userId, access),
        ).pipe(Effect.onError(() => Effect.sync(access.end)))
        if (response === undefined) {
          access.end()
          return notFound()
        }
        return access.bind(response)
      }),
    ),
  )
  app.all("/hooks/:id/*", async (c) => {
    const id = c.req.param("id")
    return (await http.hook(id, restOf(c, "/hooks", id), c.req.raw)) ?? notFound()
  })
  // Public paths kept stable for outside readers (an old feed address), served by the component
  // that declared them; anything else goes on to the app.
  app.get("*", async (c, next) => {
    const response = await http.alias(c.req.path, c.req.raw)
    if (response !== undefined) return response
    await next()
  })
  app.get("/components/:id/:sha256/:file{.+}", (c) =>
    route(
      runtime,
      c,
      "http GET /components/:id/:sha256/:file",
      Effect.promise(() => componentAsset(c, http)),
    ),
  )
}
