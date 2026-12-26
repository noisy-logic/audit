/**
 * Component routes and hooks: compiled paths, matching, and request bodies cut off at their limit.
 */
import type { ComponentMethod } from "@audit/component-sdk/server"

/** Request bodies a route takes unless it sets its own limit; hooks take far less. */
const ROUTE_BODY_BYTES = 10 * 1024 * 1024
const HOOK_BODY_BYTES = 1024 * 1024
const MAX_BODY_BYTES = 100 * 1024 * 1024

const METHODS: ReadonlyArray<ComponentMethod> = ["GET", "POST", "PUT", "PATCH", "DELETE"]

export interface Route {
  readonly method: ComponentMethod
  readonly segments: ReadonlyArray<string>
  readonly handler: (request: never) => Promise<Response>
  readonly maxBodyBytes: number
}

/** Compiles a route (`kind: "route"`, member routes) or a hook (public, smaller bodies). */
export type RouteCompiler = (
  method: string,
  path: string,
  handler: Route["handler"],
  maxBodyBytes: number | undefined,
  kind: "route" | "hook",
) => Route

export const compile: RouteCompiler = (method, path, handler, maxBodyBytes, kind) => {
  if (!METHODS.includes(method as ComponentMethod)) throw new Error(`Unknown method ${method}`)
  if (!/^\/[A-Za-z0-9:._~/-]*$/.test(path)) throw new Error(`Route paths start with /: ${path}`)
  if (
    maxBodyBytes !== undefined &&
    (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 0 || maxBodyBytes > MAX_BODY_BYTES)
  ) {
    throw new Error(`maxBodyBytes is a whole number of bytes up to ${MAX_BODY_BYTES}`)
  }
  return {
    method: method as ComponentMethod,
    segments: path.split("/").filter((segment) => segment.length > 0),
    handler,
    maxBodyBytes: maxBodyBytes ?? (kind === "route" ? ROUTE_BODY_BYTES : HOOK_BODY_BYTES),
  }
}

class BodyTooLarge extends Error {}

interface LimitedRequest {
  readonly request: Request
  /** Whether the body went past the limit, whatever the handler made of its failed read. */
  readonly overflowed: () => boolean
}

/**
 * The request with its body cut off at `limit` bytes: a declared length over it is refused at
 * once, and a body that streams past it fails the handler's read and answers 413.
 */
export const limitBody = (request: Request, limit: number): LimitedRequest | "too-large" => {
  const declared = Number(request.headers.get("content-length") ?? "0")
  if (declared > limit) return "too-large"
  let seen = 0
  const overflowed = () => seen > limit
  if (request.body === null) return { request, overflowed }
  const counted = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        seen += chunk.byteLength
        if (seen > limit) controller.error(new BodyTooLarge(`The body is over ${limit} bytes`))
        else controller.enqueue(chunk)
      },
    }),
  )
  return {
    request: new Request(request, { body: counted, duplex: "half" } as RequestInit),
    overflowed,
  }
}

/** The route matching `path`, with its `:name` values. */
export const match = (routes: ReadonlyArray<Route>, method: string, path: string) => {
  const parts = path.split("/").filter((segment) => segment.length > 0)
  for (const route of routes) {
    if (route.method !== method || route.segments.length !== parts.length) continue
    const params: Record<string, string> = {}
    const fits = route.segments.every((segment, index) => {
      const part = parts[index]!
      if (segment.startsWith(":")) {
        params[segment.slice(1)] = decodeURIComponent(part)
        return true
      }
      return segment === part
    })
    if (fits) return { route, params }
  }
  return undefined
}
