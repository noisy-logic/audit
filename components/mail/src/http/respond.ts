/**
 * JSON answers and errors. Every route answers `{ error: { code, message, field? } }` on failure,
 * and the same 404 for an id that does not exist and one that belongs to someone else.
 */
import type {
  ComponentLogger,
  ComponentMethod,
  ComponentUserRequest,
  ServerHost,
} from "@audit/component-sdk/server"
import { type Check, Invalid } from "./validate.ts"

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const notFound = (): HttpError => new HttpError(404, "not_found", "Not found")

const NO_STORE = { "cache-control": "no-store" }

export const json = (data: unknown, status = 200): Response =>
  Response.json(data, { status, headers: NO_STORE })

const errorBody = (code: string, message: string, field?: string) => ({
  error: field === undefined ? { code, message } : { code, message, field },
})

/** Wraps a handler so thrown `HttpError`s and `Invalid` inputs become answers, the rest a 500. */
export const guarded =
  (log: ComponentLogger, handler: (request: ComponentUserRequest) => Promise<Response>) =>
  async (request: ComponentUserRequest): Promise<Response> => {
    try {
      return await handler(request)
    } catch (error) {
      if (error instanceof HttpError)
        return json(errorBody(error.code, error.message), error.status)
      if (error instanceof Invalid) {
        return json(errorBody("invalid", `${error.field} ${error.message}`, error.field), 400)
      }
      log.error("Mail request failed", error)
      return json(errorBody("internal", "Something went wrong"), 500)
    }
  }

/** Registers guarded routes on the host. */
export const router =
  (host: ServerHost) =>
  (
    method: ComponentMethod,
    path: string,
    handler: (request: ComponentUserRequest) => Promise<Response>,
    options?: { readonly maxBodyBytes?: number },
  ): void =>
    host.http.route(method, path, guarded(host.log, handler), options)

const MAX_JSON_BYTES = 6 * 1024 * 1024

/**
 * The request body, read until `maxBytes` and refused beyond it. `Content-Length` is not trusted:
 * the bytes are counted as they arrive.
 */
export const readBody = async (request: Request, maxBytes: number): Promise<Buffer> => {
  if (request.body === null) return Buffer.alloc(0)
  const chunks: Array<Uint8Array> = []
  let total = 0
  for await (const chunk of request.body) {
    total += chunk.byteLength
    // Leaving the loop by throwing cancels the stream.
    if (total > maxBytes) throw new HttpError(413, "too_large", "Request body is too large")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** Reads and checks a JSON body; at most 6 MiB. */
export const readJson = async <T>(request: Request, check: Check<T>): Promise<T> => {
  const text = (await readBody(request, MAX_JSON_BYTES)).toString("utf8")
  let value: unknown
  try {
    value = text === "" ? {} : JSON.parse(text)
  } catch {
    throw new HttpError(400, "invalid", "Body is not JSON")
  }
  return check(value, "")
}

/** `limit` from the query: 1 to `max`, `fallback` when absent. */
export const limitParam = (query: URLSearchParams, fallback: number, max: number): number => {
  const raw = query.get("limit")
  if (raw === null) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Invalid("limit", `must be a whole number from 1 to ${max}`)
  }
  return value
}

export interface Cursor {
  readonly at: Date
  readonly id: string
}

/** Opaque paging cursor over `(time desc, id desc)`. */
export const encodeCursor = (cursor: Cursor): string =>
  Buffer.from(`${cursor.at.toISOString()}|${cursor.id}`).toString("base64url")

export const cursorParam = (query: URLSearchParams): Cursor | null => {
  const raw = query.get("cursor")
  if (raw === null || raw === "") return null
  const [at, id] = Buffer.from(raw, "base64url").toString().split("|")
  const date = new Date(at ?? "")
  if (id === undefined || Number.isNaN(date.getTime()) || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new Invalid("cursor", "is not valid")
  }
  return { at: date, id }
}
