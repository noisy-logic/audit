/**
 * JSON answers and refusals for the assistant's routes: `{ error: { code, message } }`, the same
 * 404 for what does not exist and what the person may not read, core's refusals kept by their
 * `_tag`, and bodies checked with Effect schemas.
 */
import type { ComponentLogger } from "@audit/component-sdk/server"
import { Schema } from "effect"

export class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export const notFound = (): Refused => new Refused(404, "not_found", "Not found")
export const forbidden = (message: string): Refused => new Refused(403, "forbidden", message)
export const invalid = (message: string): Refused => new Refused(400, "invalid", message)
/** AI is not there for this person now: off, no provider, not allowed, or over the budget. */
export const unavailable = (message: string): Refused => new Refused(409, "unavailable", message)

export const json = (data: unknown, status = 200): Response =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } })

const CORE_REFUSALS: Readonly<Record<string, readonly [number, string]>> = {
  NotFound: [404, "not_found"],
  Forbidden: [403, "forbidden"],
  Conflict: [409, "conflict"],
  ValidationError: [400, "invalid"],
}

/** Why `error` refuses, as an answer; `undefined` for a failure of the server's own. */
export const refusalOf = (error: unknown): Refused | undefined => {
  if (error instanceof Refused) return error
  if (Schema.isSchemaError(error)) return invalid(error.message)
  const tag =
    typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : ""
  const known = CORE_REFUSALS[tag]
  if (known === undefined) return undefined
  if (known[1] === "not_found") return notFound()
  return new Refused(known[0], known[1], error instanceof Error ? error.message : known[1])
}

/** A handler whose refusals become answers and whose failures a logged 500. */
export const guarded =
  <R>(log: ComponentLogger, handler: (request: R) => Promise<Response>) =>
  async (request: R): Promise<Response> => {
    try {
      return await handler(request)
    } catch (error) {
      const refusal = refusalOf(error)
      if (refusal !== undefined) {
        return json({ error: { code: refusal.code, message: refusal.message } }, refusal.status)
      }
      log.error(`Assistant request failed: ${messageOf(error)}`)
      return json({ error: { code: "internal", message: "Something went wrong" } }, 500)
    }
  }

/** The request's JSON body decoded with `schema`; a bad one is refused as invalid. */
export const body = async <S extends Schema.Top & { readonly DecodingServices: never }>(
  request: Request,
  schema: S,
): Promise<S["Type"]> => {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    throw invalid("The body is not JSON")
  }
  return Schema.decodeUnknownSync(schema)(raw)
}

/** A short message for an error that goes back to the model or into a stored result. */
export const messageOf = (error: unknown): string => {
  const refusal = refusalOf(error)
  if (refusal !== undefined) return refusal.message
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message)
  }
  return typeof error === "object" ? JSON.stringify(error) : String(error)
}
