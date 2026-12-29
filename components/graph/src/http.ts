/**
 * JSON answers and errors. Every route answers `{ error: { code, message, field? } }` on failure,
 * and the same 404 for an item that does not exist and one the person may not read. A refusal from
 * core (its error's `_tag`) keeps its meaning.
 */
import type { ComponentLogger, ComponentUserRequest } from "@audit/component-sdk/server"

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

export const invalid = (field: string, message: string): HttpError =>
  new HttpError(400, "invalid", `${field} ${message}`, field)

export const json = (data: unknown, status = 200): Response =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } })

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

/** Runs a route's handler, answering its errors; anything unexpected is logged and a 500. */
export const answering =
  (log: ComponentLogger, handle: (request: ComponentUserRequest) => Promise<Response>) =>
  async (request: ComponentUserRequest): Promise<Response> => {
    try {
      return await handle(request)
    } catch (error) {
      if (error instanceof HttpError) {
        return json(errorBody(error.code, error.message, error.field), error.status)
      }
      const tag =
        typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : ""
      const refusal = CORE_REFUSALS[tag]
      if (refusal === undefined) {
        log.error(`graph route failed: ${error instanceof Error ? error.message : String(error)}`)
        return json(errorBody("internal", "Something went wrong"), 500)
      }
      if (refusal[1] === "not_found") return json(errorBody("not_found", "Not found"), 404)
      return json(
        errorBody(refusal[1], error instanceof Error ? error.message : refusal[1]),
        refusal[0],
      )
    }
  }

/** The request's JSON body, or a 400. */
export const readJson = async (request: Request): Promise<unknown> => {
  try {
    return await request.json()
  } catch {
    throw invalid("body", "is not JSON")
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value)

/** A JSON object (not an array): the package's one guard for request bodies. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
