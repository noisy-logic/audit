/**
 * Component secrets are sealed per component under the server secret, and `audit rotate-secret`
 * moves them to a new one with everything else.
 */
import { rotateSecrets } from "@audit/application/admin/secret-rotation"
import { readSecret, writeSecret } from "@audit/application/components/host"
import { ComponentStore } from "@audit/application/components/ports"
import { Secrets } from "@audit/application/shared/secrets"
import { TRAIL_KEY_PURPOSE } from "@audit/application/trail"
import { chainTrail } from "@audit/application/trail-chain"
import { componentSecrets, trailKey } from "@audit/db/schema"
import type { ComponentId, ComponentManifest } from "@audit/domain/components/manifest"
import { makeSecrets } from "@audit/infrastructure/crypto"
import { Db } from "@audit/infrastructure/database"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { runAs, setupWorkspace, system } from "@audit/testkit/fixtures"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect, Redacted } from "effect"

const OLD = Redacted.make("old-secret-key-0123456789abcdef-0123456789")
const id = "mail" as ComponentId

let database: TestDatabase

const manifest = {
  manifestVersion: 2,
  id,
  name: "Mail",
  version: "1.0.0",
  description: "Mail",
  engines: { audit: ">=2.0.0 <4" },
  permissions: ["secrets"],
} as ComponentManifest

beforeAll(async () => {
  database = await makeTestDatabase()
  await setupWorkspace(database)
  await runAs(
    database,
    system,
  )(
    Effect.gen(function* () {
      const store = yield* ComponentStore
      yield* store.savePackage(
        {
          manifest,
          bytes: new Uint8Array([1]),
          sha256: "00",
          source: "bundled",
          installedBy: null,
        },
        "disabled",
      )
      // Everything sealed under OLD, as after a server secret change that was not rotated yet.
      yield* chainTrail
      const secrets = yield* Secrets
      const db = yield* Db
      const [row] = yield* db.select().from(trailKey).where(eq(trailKey.id, 1)).pipe(Effect.orDie)
      const plain = yield* secrets.open(TRAIL_KEY_PURPOSE, {
        ciphertext: row?.keyCiphertext ?? "",
        nonce: row?.keyNonce ?? "",
      })
      const resealed = yield* makeSecrets(OLD).seal(TRAIL_KEY_PURPOSE, Redacted.value(plain))
      yield* db
        .update(trailKey)
        .set({ keyCiphertext: resealed.ciphertext, keyNonce: resealed.nonce })
        .where(eq(trailKey.id, 1))
        .pipe(Effect.orDie)
      yield* writeSecret(id, "imap-password", "hunter2-but-longer").pipe(
        Effect.provideService(Secrets, makeSecrets(OLD)),
      )
    }),
  )
}, 60_000)

afterAll(() => database.drop())

test("secrets are stored sealed, one key per component", async () => {
  const rows = await runAs(
    database,
    system,
  )(Effect.flatMap(Db, (db) => db.select().from(componentSecrets).pipe(Effect.orDie)))
  expect(rows).toHaveLength(1)
  expect(rows[0]?.ciphertext).not.toContain("hunter2")
  // Sealed under OLD with the component's purpose: another purpose cannot open it.
  const sealed = { ciphertext: rows[0]!.ciphertext, nonce: rows[0]!.nonce }
  expect(
    await Effect.runPromise(makeSecrets(OLD).open("component:other", sealed).pipe(Effect.exit)),
  ).toMatchObject({ _tag: "Failure" })
})

test("rotate-secret re-seals component secrets under the current secret", async () => {
  const result = await runAs(database, system)(rotateSecrets(OLD).execute({}))
  expect(result.componentSecrets).toBe(1)
  expect(await runAs(database, system)(readSecret(id, "imap-password"))).toBe("hunter2-but-longer")
})
