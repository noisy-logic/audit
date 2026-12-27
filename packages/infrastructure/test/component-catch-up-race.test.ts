/**
 * A project created at the same moment a component starts subscribing durably to
 * `ProjectChanged` reaches it exactly once: through the change's own outbox row, or through the
 * catch-up, never both and never neither. Each side runs in its own transaction on its own
 * connection, held open while the other one runs.
 */
import { afterAll, beforeAll, expect, test } from "bun:test"
import { ComponentEvents } from "@audit/application/components/ports"
import { createProject } from "@audit/application/projects/commands"
import { Transactions } from "@audit/application/shared/transactions"
import type { ComponentId } from "@audit/domain/components/manifest"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { type Person, runAs, setupWorkspace } from "@audit/testkit/fixtures"
import { Deferred, Effect, Fiber } from "effect"
import { SqlClient } from "effect/sql"

let db: TestDatabase
let owner: Person

beforeAll(async () => {
  db = await makeTestDatabase()
  owner = await setupWorkspace(db)
}, 60_000)

afterAll(async () => {
  await db?.drop()
})

const manifest = {
  id: "late",
  contributes: { events: { subscribe: [{ type: "ProjectChanged", durable: true }] } },
}

/** The component starts subscribing: its row and its catch-up, in one transaction. */
const subscribe = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* sql`
      insert into components (id, version, name, manifest, package, sha256, size, status, source)
      values (${id}, '1.0.0', ${id}, ${JSON.stringify({ ...manifest, id })}::jsonb, '\\x00'::bytea,
        'hash', 1, 'enabled', 'bundled')`.pipe(Effect.orDie)
    yield* (yield* ComponentEvents).catchUp(id as ComponentId, ["ProjectChanged"])
  })

const project = (key: string) =>
  createProject.execute({ key, name: key }).pipe(Effect.map((created) => created.id))

/** Runs `first` in a transaction held open until `second`, in its own, has started. */
const overlapping = <A, B>(
  first: Effect.Effect<A, unknown, never>,
  second: Effect.Effect<B, unknown, never>,
) =>
  runAs(
    db,
    owner.actor,
  )(
    Effect.gen(function* () {
      const transactions = yield* Transactions
      const firstDone = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const held = yield* transactions
        .withTransaction(
          first.pipe(
            Effect.tap(() => Deferred.succeed(firstDone, undefined)),
            Effect.tap(() => Deferred.await(release)),
          ),
        )
        .pipe(Effect.forkChild)
      yield* Deferred.await(firstDone)
      const other = yield* transactions.withTransaction(second).pipe(Effect.forkChild)
      // Long enough for the second to reach whatever it waits on, if it waits.
      yield* Effect.sleep("300 millis")
      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(held)
      yield* Fiber.join(other)
    }) as Effect.Effect<void, never, never>,
  )

const delivered = async (component: string, projectId: string) =>
  (
    await db.superuser<{ count: number }[]>`
      select count(*)::int as count from component_events
      where component_id = ${component} and item_id = ${projectId}`
  )[0]!.count

test("a project committed while the subscription starts is caught up once", async () => {
  let id = ""
  await overlapping(
    project("RACEA").pipe(Effect.tap((created) => Effect.sync(() => (id = created)))) as never,
    subscribe("late-a") as never,
  )
  expect(await delivered("late-a", id)).toBe(1)
})

test("a project created while the subscription is starting gets its own event once", async () => {
  let id = ""
  await overlapping(
    subscribe("late-b") as never,
    project("RACEB").pipe(Effect.tap((created) => Effect.sync(() => (id = created)))) as never,
  )
  expect(await delivered("late-b", id)).toBe(1)
})
