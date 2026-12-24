import { QueryClient } from "@tanstack/react-query"
import { errorKind, type ErrorKind } from "./errors.ts"

/** Failures that asking again cannot fix: the item is gone, hidden from this person, or the session ended. */
const FINAL: Partial<Record<ErrorKind, true>> = {
  notFound: true,
  forbidden: true,
  unauthorized: true,
}

/** Retries a failed query up to three times, but never one the server refused or could not find. */
export const shouldRetry = (failureCount: number, error: unknown): boolean =>
  failureCount < 3 && FINAL[errorKind(error)] !== true

/** The app's query client: a missing or forbidden item answers at once instead of after retries. */
export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: { queries: { refetchOnWindowFocus: false, retry: shouldRetry } },
  })
