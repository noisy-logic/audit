import { expect, test } from "bun:test"
import { APP_ROLE, databaseLayer } from "@audit/infrastructure/database"
import { pgBossLayer } from "@audit/infrastructure/jobs"
import { makeTestDatabase } from "@audit/testkit/database"
import { Effect, Layer, ManagedRuntime } from "effect"

test("servers starting at the same moment all start", async () => {
  const database = await makeTestDatabase()
  const url = database.config.databaseUrl
  const servers = Array.from({ length: 6 }, () =>
    ManagedRuntime.make(
      pgBossLayer({ url, setupUrl: database.config.databaseMigratorUrl, jobs: [] }).pipe(
        Layer.provide(databaseLayer({ url, role: APP_ROLE, maxConnections: 1 })),
        Layer.orDie,
      ),
    ),
  )
  try {
    const starts = await Promise.allSettled(servers.map((server) => server.runPromise(Effect.void)))
    expect(
      starts.flatMap((start) => (start.status === "rejected" ? [`${start.reason}`] : [])),
    ).toEqual([])
  } finally {
    await Promise.all(servers.map((server) => server.dispose()))
    await database.drop()
  }
}, 60_000)
