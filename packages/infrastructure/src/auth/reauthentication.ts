/**
 * Checks a signed-in person again, against what Better Auth stores: the credential account's
 * argon2 hash, or the enrolled TOTP secret (decrypted as Better Auth does). Passkeys need a browser
 * ceremony with a fresh challenge, which this server-side check cannot run.
 */
import { AuthCipher, Reauthentication } from "@audit/application/identity/ports"
import { account, twoFactor } from "@audit/db/schema"
import { createOTP } from "@better-auth/utils/otp"
import { and, eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { verifyPassword } from "../passwords/argon2.ts"

/** The digits and period the two-factor plugin is configured with (`makeAuth`). */
const TOTP = { digits: 6, period: 30 } as const

export const reauthenticationLayer = Layer.effect(
  Reauthentication,
  Effect.gen(function* () {
    const db = yield* Db
    const cipher = yield* AuthCipher
    const credential = (userId: string) =>
      db
        .select({ hash: account.password })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, "credential")))
        .pipe(
          Effect.map(([row]) => row?.hash ?? null),
          Effect.orDie,
        )
    return Reauthentication.of({
      hasPassword: (userId) => credential(userId).pipe(Effect.map((hash) => hash !== null)),
      password: (userId, password) =>
        Effect.gen(function* () {
          const hash = yield* credential(userId)
          if (hash === null) return "unavailable" as const
          const ok = yield* Effect.promise(() => verifyPassword(password, hash))
          return ok ? ("ok" as const) : ("wrong" as const)
        }),
      totp: (userId, code) =>
        Effect.gen(function* () {
          const [row] = yield* db
            .select({ secret: twoFactor.secret })
            .from(twoFactor)
            .where(and(eq(twoFactor.userId, userId), eq(twoFactor.verified, true)))
            .pipe(Effect.orDie)
          if (row === undefined) return "unavailable" as const
          const secret = yield* cipher.decrypt(row.secret)
          const ok = yield* Effect.promise(() => createOTP(secret, TOTP).verify(code))
          return ok ? ("ok" as const) : ("wrong" as const)
        }),
    })
  }),
)
