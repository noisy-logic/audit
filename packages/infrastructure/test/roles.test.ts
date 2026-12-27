import { afterAll, expect, test } from "bun:test"
import { ensureRole, pgLayer } from "@audit/infrastructure/database"
import { makeTestDatabase } from "@audit/testkit/database"
import { Effect, ManagedRuntime } from "effect"
import { SqlClient } from "effect/sql"

const role = `audit_role_${Bun.randomUUIDv7().replaceAll("-", "").slice(-12)}`
const databases = await Promise.all([makeTestDatabase(), makeTestDatabase()])

afterAll(async () => {
  await databases[0].superuser.unsafe(`drop role if exists "${role}"`)
  await Promise.all(databases.map((database) => database.drop()))
})

test("two databases of one server may create the same role at the same moment", async () => {
  const creating = Promise.withResolvers<void>()
  const commit = Promise.withResolvers<void>()
  const run = (index: 0 | 1, after: Effect.Effect<void>) => {
    const runtime = ManagedRuntime.make(
      pgLayer({ url: databases[index].config.databaseMigratorUrl, maxConnections: 1 }),
    )
    return runtime
      .runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* sql.withTransaction(Effect.andThen(ensureRole(role), after))
        }),
      )
      .finally(() => runtime.dispose())
  }
  // The first has created the role and not committed when the second tries.
  const first = run(
    0,
    Effect.promise(() => (creating.resolve(), commit.promise)),
  )
  await creating.promise
  const second = run(1, Effect.void)
  await Bun.sleep(200)
  commit.resolve()
  await Promise.all([first, second])
  const found = await databases[1]
    .superuser`select count(*)::int as n from pg_roles where rolname = ${role}`
  expect(found[0].n).toBe(1)
})
