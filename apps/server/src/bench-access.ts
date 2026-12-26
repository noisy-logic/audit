#!/usr/bin/env bun
/**
 * `bun run bench:access`: times the effective-access queries every list, search and check builds
 * on (`visibleTo`, `rolesOnEntities`, the container rebuild, the per-request workspace rights) against the configured database and
 * prints p50/p95 per query. Run `audit seed --demo` first. It writes nothing: the rebuild runs in
 * a transaction that is rolled back.
 */
import type { EntityId, UserId } from "@audit/domain/ids"
import { readAppConfig } from "@audit/infrastructure/config"
import { Db } from "@audit/infrastructure/database"
import {
  rebuildContainerAccess,
  roleOnEntity,
  rolesOnEntities,
  visibleTo,
} from "@audit/infrastructure/persistence/access"
import { grantsOf } from "@audit/infrastructure/persistence/authz"
import { makeRandom } from "@audit/application/dev/seed-demo"
import { sql } from "drizzle-orm"
import { Data, Effect, Layer, ManagedRuntime } from "effect"
import { SqlClient } from "effect/sql"
import { makeInfrastructureLayer } from "./composition/layers.ts"

/** The database has no workspace member to run the benchmark as. */
export class NoMember extends Data.TaggedError("NoMember")<{ readonly message: string }> {}

/** Thrown to roll the timed rebuild back. */
class RollBack extends Data.TaggedError("RollBack")<{ readonly elapsed: number }> {}

const ROUNDS = 40

const percentile = (sorted: ReadonlyArray<number>, p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0

const summarize = (label: string, samples: ReadonlyArray<number>) => {
  const sorted = [...samples].sort((a, b) => a - b)
  console.log(
    `${label.padEnd(26)} n=${sorted.length}  p50=${percentile(sorted, 0.5).toFixed(1)} ms  p95=${percentile(sorted, 0.95).toFixed(1)} ms`,
  )
}

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const start = performance.now()
    yield* effect.pipe(Effect.orDie)
    return performance.now() - start
  })

const program = Effect.gen(function* () {
  const db = yield* Db
  const people = (yield* db
    .execute<{ id: UserId; role: string }>(sql`select user_id as id, role from workspace_members`)
    .pipe(Effect.orDie)).rows
  const member = people.find((person) => person.role === "member")
  const admin = people.find((person) => person.role === "admin" || person.role === "owner")
  if (member === undefined || admin === undefined) {
    return yield* new NoMember({ message: "no member found; run `audit seed --demo` first" })
  }
  const ids = (yield* db
    .execute<{ id: EntityId }>(sql`select id from entities where deleted_at is null`)
    .pipe(Effect.orDie)).rows.map((row) => row.id)
  console.log(`${ids.length} entities, ${people.length} members`)
  const rnd = makeRandom(11)
  const sample = (n: number) => Array.from({ length: n }, () => rnd.pick(ids))
  const samples: Record<string, number[]> = {}
  const add = (label: string, elapsed: number) => {
    ;(samples[label] ??= []).push(elapsed)
  }

  for (let round = 0; round < ROUNDS; round++) {
    for (const [who, person] of [
      ["member", member],
      ["admin", admin],
    ] as const) {
      add(
        `visible list (${who})`,
        yield* timed(
          db.execute(sql`select count(*) from entities e
            where e.deleted_at is null and ${visibleTo(person.id, sql`e.id`)}`),
        ),
      )
      const batch = sample(50).map((id) => sql`${id}::uuid`)
      add(
        `visible 50 ids (${who})`,
        yield* timed(
          db.execute(sql`select e.id from entities e
            where e.id in (${sql.join(batch, sql`, `)}) and ${visibleTo(person.id, sql`e.id`)}`),
        ),
      )
      add(`role on one (${who})`, yield* timed(db.execute(roleOnEntity(person.id, rnd.pick(ids)))))
      add(`workspace rights (${who})`, yield* timed(db.execute(grantsOf(person.id))))
    }
    add(
      "roles all × 20 ids",
      yield* timed(
        db.execute(
          rolesOnEntities(
            people.map((person) => person.id),
            sample(20),
          ),
        ),
      ),
    )
    if (round % 4 === 0) {
      const rebuild = yield* (yield* SqlClient.SqlClient)
        .withTransaction(
          Effect.gen(function* () {
            const start = performance.now()
            for (const statement of rebuildContainerAccess({})) {
              yield* db.execute(statement).pipe(Effect.orDie)
            }
            return yield* new RollBack({ elapsed: performance.now() - start })
          }),
        )
        .pipe(
          Effect.catchTag("RollBack", (rolledBack) => Effect.succeed(rolledBack.elapsed)),
          Effect.orDie,
        )
      add("container rebuild (all)", rebuild)
    }
  }
  return samples
})

const config = await Effect.runPromise(readAppConfig)
const runtime = ManagedRuntime.make(makeInfrastructureLayer(config).pipe(Layer.orDie))
try {
  const samples = await runtime.runPromise(program)
  for (const [label, values] of Object.entries(samples)) summarize(label, values)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  await runtime.dispose()
}
