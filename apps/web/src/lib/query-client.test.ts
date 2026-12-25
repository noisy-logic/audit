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

describe("a change during a query's first load", () => {
  const setup = () => {
    const client = createQueryClient()
    const answers: Array<(value: string) => void> = []
    const observer = new QueryObserver(client, {
      queryKey: ["backlinks", "a"],
      queryFn: () => {
        const { promise, resolve } = Promise.withResolvers<string>()
        answers.push(resolve)
        return promise
      },
    })
    const stop = observer.subscribe(() => {})
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
    return { client, answers, observer, stop, settle }
  }

  test("asks again after the first answer, once for many changes", async () => {
    const { client, answers, observer, stop, settle } = setup()
    void client.invalidateQueries({ queryKey: ["backlinks"] })
    void client.invalidateQueries({ queryKey: ["backlinks", "a"] })
    expect(answers).toHaveLength(1)
    answers[0]?.("read before the change")
    await settle()
    expect(answers).toHaveLength(2)
    answers[1]?.("read after it")
    await settle()
    expect(observer.getCurrentResult().data).toBe("read after it")
    expect(answers).toHaveLength(2)
    stop()
  })

  test("asks only once when nothing changed", async () => {
    const { answers, stop, settle } = setup()
    answers[0]?.("first")
    await settle()
    expect(answers).toHaveLength(1)
    stop()
  })
})
