import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { defineJob, Jobs } from "@audit/application/shared/jobs"
import { APP_ROLE, databaseLayer } from "@audit/infrastructure/database"
import { pgBossLayer } from "@audit/infrastructure/jobs"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import { SqlClient } from "effect/sql"

const pingJob = defineJob("test.ping", Schema.Struct({ n: Schema.Number }))
const groupJob = defineJob("test.group", Schema.Struct({ n: Schema.Number }))

let database: TestDatabase
let runtime: ManagedRuntime.ManagedRuntime<Jobs | SqlClient.SqlClient, never>

beforeAll(async () => {
  database = await makeTestDatabase()
  const db = databaseLayer({ url: database.config.databaseUrl, role: APP_ROLE, maxConnections: 4 })
  runtime = ManagedRuntime.make(
    pgBossLayer({
      url: database.config.databaseUrl,
      setupUrl: database.config.databaseMigratorUrl,
      jobs: [pingJob, groupJob],
    }).pipe(Layer.provideMerge(db), Layer.orDie),
  )
  await runtime.runPromise(Effect.void)
}, 60_000)

afterAll(async () => {
  await runtime?.dispose()
  await database?.drop()
})

const enqueue = (n: number, singletonKey: string) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const jobs = yield* Jobs
      yield* jobs.enqueue(pingJob, { n }, { singletonKey, startAfter: 3600 })
    }),
  )

const waiting = async (singletonKey: string) => {
  const [row] = await database.superuser`
    select count(*)::int as n from pgboss.job
    where name = ${pingJob.name} and singleton_key = ${singletonKey}`
  return row.n as number
}

describe("pg-boss jobs", () => {
  test("a singleton key queues one job while one is waiting", async () => {
    await enqueue(1, "series-a:10")
    await enqueue(2, "series-a:10")
    await Promise.all([enqueue(3, "series-a:10"), enqueue(4, "series-a:10")])
    expect(await waiting("series-a:10")).toBe(1)
    await enqueue(5, "series-b:10")
    expect(await waiting("series-b:10")).toBe(1)
  })

  test("a keyed job enqueued in a rolled-back transaction leaves the key free", async () => {
    await runtime
      .runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const jobs = yield* Jobs
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* jobs.enqueue(pingJob, { n: 1 }, { singletonKey: "rolled-back" })
              return yield* Effect.fail("rollback")
            }),
          )
        }),
      )
      .catch(() => undefined)
    expect(await waiting("rolled-back")).toBe(0)
    await enqueue(2, "rolled-back")
    expect(await waiting("rolled-back")).toBe(1)
  })

  test("a group's backlog runs one job after another, not one per polling interval", async () => {
    const done: Array<number> = []
    const all = Promise.withResolvers<void>()
    await runtime.runPromise(
      Effect.gen(function* () {
        const jobs = yield* Jobs
        // As the component runtime works its queue: a few at once, one of a group at a time.
        const handle = ({ n }: { readonly n: number }) =>
          Effect.sync(() => {
            done.push(n)
            if (done.length === 20) all.resolve()
          })
        yield* jobs.work(groupJob, handle, {
          concurrency: 4,
          perGroup: 1,
          pollingIntervalSeconds: 2,
        })
      }),
    )
    const started = Date.now()
    await runtime.runPromise(
      Effect.gen(function* () {
        const jobs = yield* Jobs
        for (let n = 1; n <= 20; n += 1) yield* jobs.enqueue(groupJob, { n }, { group: "one" })
      }),
    )
    await all.promise
    expect(done.toSorted((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, at) => at + 1))
    // pg-boss alone runs the group's next job at a worker's next poll: about 20 s for these.
    expect(Date.now() - started).toBeLessThan(8_000)
  }, 60_000)
})
