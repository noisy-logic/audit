/**
 * Component secrets are sealed per component (and a person's per person) under the server secret,
 * and `audit rotate-secret` moves them to a new one with everything else. A person's secrets are
 * not handed out while they are deactivated, and go with them when they are deleted, together
 * with the rows of the tables the component declares as personal data, even while it is disabled.
 */
import { rotateSecrets } from "@audit/application/admin/secret-rotation"
import { deactivateMember, reactivateMember } from "@audit/application/identity/commands"
import { deleteMember } from "@audit/application/people/commands"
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
import {
  addPerson,
  exitAs,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "@audit/testkit/fixtures"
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
  contributes: { personalData: [{ table: "accounts", column: "user_id" }] },
} as ComponentManifest

let owner: Person
let member: Person

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  member = await addPerson(database, owner, "Mia", "member")
  // The component's own table, as its migrations would have made it; the component stays disabled.
  await database.superuser.unsafe(`
    create schema component_mail;
    create table component_mail.accounts (user_id uuid not null, login text not null);
    grant usage on schema component_mail to audit_app;
    grant select, insert, update, delete on component_mail.accounts to audit_app;
    insert into component_mail.accounts values ('${member.userId}', 'mia'), ('${owner.userId}', 'own');`)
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
      yield* writeSecret(id, "token", "mia-token-0123", member.userId).pipe(
        Effect.provideService(Secrets, makeSecrets(OLD)),
      )
    }),
  )
}, 60_000)

afterAll(() => database.drop())

const rows = () =>
  runAs(
    database,
    system,
  )(Effect.flatMap(Db, (db) => db.select().from(componentSecrets).pipe(Effect.orDie)))

test("secrets are stored sealed, one key per component", async () => {
  const own = (await rows()).filter((secret) => secret.userId === null)
  expect(own).toHaveLength(1)
  expect(own[0]?.ciphertext).not.toContain("hunter2")
  // Sealed under OLD with the component's purpose: another purpose cannot open it.
  const sealed = { ciphertext: own[0]!.ciphertext, nonce: own[0]!.nonce }
  expect(
    await Effect.runPromise(makeSecrets(OLD).open("component:other", sealed).pipe(Effect.exit)),
  ).toMatchObject({ _tag: "Failure" })
})

test("rotate-secret re-seals component secrets under the current secret", async () => {
  const result = await runAs(database, system)(rotateSecrets(OLD).execute({}))
  expect(result.componentSecrets).toBe(2)
  expect(await runAs(database, system)(readSecret(id, "imap-password"))).toBe("hunter2-but-longer")
})

test("a person's secret is sealed for them alone", async () => {
  const [row] = (await rows()).filter((secret) => secret.userId === member.userId)
  expect(row?.ciphertext).not.toContain("mia-token")
  const sealed = { ciphertext: row!.ciphertext, nonce: row!.nonce }
  // Neither the component's own purpose nor another person's opens it.
  for (const purpose of ["component:mail", `component:mail:user:${owner.userId}`]) {
    expect(
      await Effect.runPromise(makeSecrets(OLD).open(purpose, sealed).pipe(Effect.exit)),
    ).toMatchObject({ _tag: "Failure" })
  }
})

test("rotate-secret re-seals people's secrets too", async () => {
  // The rotation above re-sealed both; each opens under the current key for its own slot.
  expect(await runAs(database, system)(readSecret(id, "token", member.userId))).toBe(
    "mia-token-0123",
  )
  expect(await runAs(database, system)(readSecret(id, "token", owner.userId))).toBeNull()
})

test("a deactivated person's secrets are kept but not handed out", async () => {
  await runAs(database, owner.actor)(deactivateMember.execute(member.userId))
  expect(await runAs(database, system)(readSecret(id, "token", member.userId))).toBeNull()
  const refused = await exitAs(database, system)(writeSecret(id, "token", "new", member.userId))
  expect(refused._tag).toBe("Failure")
  await runAs(database, owner.actor)(reactivateMember.execute(member.userId))
  expect(await runAs(database, system)(readSecret(id, "token", member.userId))).toBe(
    "mia-token-0123",
  )
})

test("deleting a person deletes their secrets and personal rows, also of a disabled component", async () => {
  await runAs(database, owner.actor)(deleteMember.execute(member.userId))
  const left = await rows()
  expect(left.map((secret) => secret.userId)).toEqual([null])
  const accounts = await database.superuser.unsafe<Array<{ user_id: string }>>(
    "select user_id from component_mail.accounts",
  )
  expect(accounts.map((row) => row.user_id)).toEqual([owner.userId])
})
