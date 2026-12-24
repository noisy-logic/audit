import { t } from "@lingui/core/macro"
import { errorKind, validationField } from "../../../lib/errors.ts"

export interface Problem {
  /** `secret`: the password or code; `confirm`: the typed id of a purge; `null`: the change. */
  readonly field: "secret" | "confirm" | null
  readonly message: string
}

/** The server's own explanation (a package's problem, an engine range), when it gave one. */
const serverMessage = (error: unknown): string | null => {
  if (typeof error !== "object" || error === null) return null
  const detail = "detail" in error ? error.detail : error
  if (typeof detail !== "object" || detail === null || !("message" in detail)) return null
  return typeof detail.message === "string" && detail.message !== "" ? detail.message : null
}

/** A failed component change, in words for the owner. */
export const problemOf = (error: unknown): Problem => {
  const field = validationField(error)
  switch (errorKind(error)) {
    case "validation":
      if (field === "password") return { field: "secret", message: t`Enter your password.` }
      if (field === "confirm") {
        return { field: "confirm", message: t`Type the component's id exactly to confirm.` }
      }
      return {
        field: null,
        message: t`The server refused it: ${serverMessage(error) ?? t`the package is not valid.`}`,
      }
    case "forbidden":
      return {
        field: "secret",
        message: t`That did not confirm it is you: ${serverMessage(error) ?? t`the password or code is not correct.`}`,
      }
    case "rateLimited":
      return { field: null, message: t`Too many attempts. Wait a moment and try again.` }
    case "conflict":
      return { field: null, message: serverMessage(error) ?? t`It changed meanwhile. Refresh.` }
    case "network":
      return { field: null, message: t`Cannot reach the server. Check your connection.` }
    default:
      return {
        field: null,
        message: serverMessage(error) ?? t`Something went wrong. Try again.`,
      }
  }
}
