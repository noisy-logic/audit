import { describe, expect, test } from "bun:test"
import { QueryObserver } from "@tanstack/react-query"
import { createQueryClient } from "./query-client.ts"

/** Runs a query the way a component does (an observer, the client's retry policy) until it fails. */
const callsUntilFailure = async (tag: string): Promise<number> => {
  const client = createQueryClient()
  let calls = 0
  const observer = new QueryObserver(client, {
    queryKey: [tag],
    queryFn: () => {
      calls += 1
      return Promise.reject({ _tag: tag })
    },
    retryDelay: 0,
  })
  const failed = Promise.withResolvers<void>()
  const unsubscribe = observer.subscribe((result) => {
    if (result.status === "error") failed.resolve()
  })
  await failed.promise
  unsubscribe()
  return calls
}

describe("createQueryClient", () => {
  test.each(["NotFound", "Forbidden", "Unauthorized"])(
    "a %s answer fails the query at once, without retries",
    async (tag) => {
      expect(await callsUntilFailure(tag)).toBe(1)
    },
  )

  test("other failures are still retried", async () => {
    expect(await callsUntilFailure("HttpClientError")).toBe(4)
  })
})
