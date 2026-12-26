import { describe, expect, test } from "bun:test"
import { Deferred, Effect, Layer, ManagedRuntime } from "effect"
import { Hono } from "hono"
import type { AppEnv } from "../src/presentation/http/env.ts"
import { runResponse } from "../src/presentation/http/run.ts"

/**
 * A route that waits until the client has gone, then records that it finished. A page reloaded
 * right after a save aborts that save's request while the server works on it.
 */
const abandoned = async (method: "GET" | "POST") => {
  const runtime = ManagedRuntime.make(Layer.empty)
  const started = Promise.withResolvers<void>()
  const gone = Deferred.makeUnsafe<void>()
  let finished = false
  const app = new Hono<AppEnv>()
  app.on(method, "/work", (c) =>
    runResponse(
      runtime,
      c,
      "test",
      Effect.gen(function* () {
        started.resolve()
        yield* Deferred.await(gone)
        finished = true
        return new Response(null, { status: 204 })
      }),
    ),
  )
  const client = new AbortController()
  const answer = app.request("/work", { method, signal: client.signal })
  await started.promise
  client.abort()
  Effect.runSync(Deferred.succeed(gone, undefined))
  const response = await answer
  await runtime.dispose()
  return { status: response.status, finished }
}

describe("a request whose client goes away", () => {
  test("a write runs to its end", async () => {
    expect(await abandoned("POST")).toEqual({ status: 204, finished: true })
  })

  test("a read stops", async () => {
    expect(await abandoned("GET")).toEqual({ status: 499, finished: false })
  })
})
