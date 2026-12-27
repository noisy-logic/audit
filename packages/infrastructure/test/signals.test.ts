/**
 * Instance signals over LISTEN/NOTIFY: who hears a notice, and what happens when the listening
 * connection is lost.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { InstanceSignals, SIGNALS_RECONNECTED } from "@audit/application/shared/signals"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { Effect, Scope } from "effect"

let database: TestDatabase
let scope: Scope.Closeable
const heard: Array<{ readonly data: unknown; readonly origin: string }> = []
let reconnected = 0

/** Settles each time a handler runs, so a test awaits the notice itself rather than a delay. */
let changed = Promise.withResolvers<void>()
const notify = () => {
  changed.resolve()
  changed = Promise.withResolvers<void>()
}
const until = async (check: () => boolean) => {
  while (!check()) await changed.promise
}

const publish = (data: unknown) =>
  database.runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* InstanceSignals).publish("test.topic", data)
    }),
  )

beforeAll(async () => {
  database = await makeTestDatabase()
  scope = await Effect.runPromise(Scope.make())
  await database.runtime.runPromise(
    Effect.gen(function* () {
      const signals = yield* InstanceSignals
      yield* signals.subscribe("test.topic", (data, origin) =>
        Effect.sync(() => {
          heard.push({ data, origin })
          notify()
        }),
      )
      yield* signals.subscribe(SIGNALS_RECONNECTED, () =>
        Effect.sync(() => {
          reconnected++
          notify()
        }),
      )
    }).pipe(Scope.provide(scope)),
  )
})

afterAll(async () => {
  await Effect.runPromise(Scope.close(scope, Effect.void.pipe(Effect.exit) as never))
  await database?.drop()
})

test("the sender hears its own notice, marked as its own", async () => {
  await publish({ n: 1 })
  await until(() => heard.length === 1)
  expect(heard[0]).toEqual({ data: { n: 1 }, origin: "self" })
})

test("a lost listening connection comes back and says notices may be lost", async () => {
  const killed = await database.superuser`
    select pg_terminate_backend(pid) as ok from pg_stat_activity
    where datname = current_database() and query ilike 'listen%'`
  expect(killed.length).toBe(1)
  await until(() => reconnected === 1)
  await publish({ n: 2 })
  await until(() => heard.length === 2)
  expect(heard[1]).toEqual({ data: { n: 2 }, origin: "self" })
}, 15_000)
