/**
 * Confirming who you are again: the password against the credential account, or, for an account
 * without a password, a current code from the enrolled authenticator app.
 */
import { AuthCipher, Reauthentication } from "@audit/application/identity/ports"
import { account, twoFactor } from "@audit/db/schema"
import { reauthenticationLayer } from "@audit/infrastructure/auth/reauthentication"
import { Db } from "@audit/infrastructure/database"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD, type Person, runAs, setupWorkspace, system } from "@audit/testkit/fixtures"
import { createOTP } from "@better-auth/utils/otp"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"

const SECRET = "totp-secret-for-the-reauth-test"

let database: TestDatabase
let owner: Person

const reauth = <A>(use: (service: Reauthentication["Service"]) => Effect.Effect<A>) =>
  runAs(
    database,
    system,
  )(Effect.flatMap(Reauthentication, use).pipe(Effect.provide(reauthenticationLayer)))

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
}, 60_000)

afterAll(() => database.drop())

test("the password is checked against the account's own credential", async () => {
  expect(await reauth((service) => service.password(owner.userId, PASSWORD))).toBe("ok")
  expect(await reauth((service) => service.password(owner.userId, "something else"))).toBe("wrong")
})

test("without two-factor enrolment a code cannot confirm", async () => {
  expect(await reauth((service) => service.totp(owner.userId, "123456"))).toBe("unavailable")
})

test("an account without a password confirms with a current authenticator code", async () => {
  await runAs(
    database,
    system,
  )(
    Effect.gen(function* () {
      const db = yield* Db
      const cipher = yield* AuthCipher
      yield* db
        .update(account)
        .set({ password: null })
        .where(eq(account.userId, owner.userId))
        .pipe(Effect.orDie)
      yield* db
        .insert(twoFactor)
        .values({
          userId: owner.userId,
          secret: yield* cipher.encrypt(SECRET),
          backupCodes: yield* cipher.encrypt("[]"),
          verified: true,
        })
        .pipe(Effect.orDie)
    }),
  )
  expect(await reauth((service) => service.password(owner.userId, PASSWORD))).toBe("unavailable")
  const code = await createOTP(SECRET, { digits: 6, period: 30 }).totp()
  expect(await reauth((service) => service.totp(owner.userId, code))).toBe("ok")
  const wrong = code === "000000" ? "111111" : "000000"
  expect(await reauth((service) => service.totp(owner.userId, wrong))).toBe("wrong")
})
