/** Coarse categories the UI turns into translated copy. */
export type ErrorKind =
  | "unauthorized"
  | "forbidden"
  | "notFound"
  | "conflict"
  | "validation"
  | "rateLimited"
  /** The request never got an answer: offline, DNS, connection refused. */
  | "network"
  /** The server answered, but with a failure the client cannot read (HTTP 5xx, bad body). */
  | "server"
  | "unknown"

const tagOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string"
    ? error._tag
    : undefined

/** The `HttpClientError` reason tag, on the error itself or inside an `ApiError` detail. */
const transportReason = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null) return undefined
  const inner = "reason" in error ? error : "detail" in error ? error.detail : undefined
  if (typeof inner !== "object" || inner === null || !("reason" in inner)) return undefined
  return tagOf(inner.reason)
}

export const errorKind = (error: unknown): ErrorKind => {
  switch (tagOf(error)) {
    case "Unauthorized":
      return "unauthorized"
    case "Forbidden":
      return "forbidden"
    case "NotFound":
      return "notFound"
    case "Conflict":
      return "conflict"
    case "ValidationError":
      return "validation"
    case "RateLimited":
      return "rateLimited"
    case undefined:
      return "unknown"
    default: {
      if (tagOf(error)?.startsWith("HttpClient") !== true) return "unknown"
      const reason = transportReason(error)
      // Without a readable reason, being offline is the one cause the browser can confirm.
      if (reason === undefined) {
        return typeof navigator !== "undefined" && !navigator.onLine ? "network" : "server"
      }
      return reason === "TransportError" ? "network" : "server"
    }
  }
}

/** Field name a `ValidationError` points at, when the server gave one. */
export const validationField = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null) return undefined
  const detail = "detail" in error ? error.detail : error
  if (typeof detail !== "object" || detail === null || !("field" in detail)) return undefined
  return typeof detail.field === "string" ? detail.field : undefined
}

/**
 * The server's own sentence for a refusal it explained (a `ValidationError`, `Conflict`…), so a
 * dialog says what is wrong instead of "Something went wrong"; none for a failure without one.
 */
export const serverMessage = (error: unknown): string | undefined => {
  const kind = errorKind(error)
  if (kind === "unknown" || kind === "network" || kind === "server") return undefined
  if (typeof error !== "object" || error === null) return undefined
  const detail = "detail" in error && typeof error.detail === "object" ? error.detail : error
  if (detail === null || !("message" in detail)) return undefined
  return typeof detail.message === "string" && detail.message.trim() !== ""
    ? detail.message
    : undefined
}
