/**
 * JSON answers and errors. Every route answers `{ error: { code, message, field? } }` on failure,
 * and the same 404 for an item that does not exist and one the person may not read. A refusal
 * from core (its error's `_tag`) keeps its meaning: not found, forbidden, conflict or invalid.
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
    readonly field?: string,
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

/** Core's refusals by their `_tag`, as answers. */
const CORE_REFUSALS: Readonly<Record<string, readonly [number, string]>> = {
  NotFound: [404, "not_found"],
  Forbidden: [403, "forbidden"],
  Conflict: [409, "conflict"],
  ValidationError: [400, "invalid"],
}

/** An error as an answer: ours, a bad input, or core's refusal; `undefined` for anything else. */
export const answerFor = (error: unknown): Response | undefined => {
  if (error instanceof HttpError) {
    return json(errorBody(error.code, error.message, error.field), error.status)
  }
  if (error instanceof Invalid) {
    return json(errorBody("invalid", `${error.field} ${error.message}`, error.field), 400)
  }
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : ""
  const refusal = CORE_REFUSALS[tag]
  if (refusal === undefined) return undefined
  // A missing item and one the person may not read answer alike.
  if (refusal[1] === "not_found") return json(errorBody("not_found", "Not found"), 404)
  const message = error instanceof Error ? error.message : refusal[1]
  const field =
    typeof error === "object" &&
    error !== null &&
    "field" in error &&
    typeof error.field === "string"
      ? error.field
      : undefined
  return json(errorBody(refusal[1], message, field), refusal[0])
}

/** Wraps a handler so known refusals become answers and the rest a 500. */
export const guarded =
  <R>(log: ComponentLogger, handler: (request: R) => Promise<Response>) =>
  async (request: R): Promise<Response> => {
    try {
      return await handler(request)
    } catch (error) {
      const answer = answerFor(error)
      if (answer !== undefined) return answer
      log.error("Calendar request failed", error)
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

/**
 * The request body, read until `maxBytes` and refused beyond it. `Content-Length` is not trusted:
 * the bytes are counted as they arrive.
 */
const readBody = async (request: Request, maxBytes: number): Promise<Buffer> => {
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

/** The most a JSON body may weigh: an import of 2 million characters, escaped. */
export const MAX_JSON_BYTES = 13 * 1024 * 1024

/** Reads and checks a JSON body. */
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
