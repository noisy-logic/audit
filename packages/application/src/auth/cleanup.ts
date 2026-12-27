/**
 * Daily: single-use tokens past their expiry, and sessions that ended (revoked or expired) a week
 * ago, go. Ended sessions keep the address and user agent they were bound to, which nobody needs
 * once the session cannot come back; sign-ins stay in the audit trail.
 */
import { Effect, Schema } from "effect"
import { defineJob } from "../shared/jobs.ts"
import { AuthStore } from "./ports.ts"

const ENDED_SESSIONS_KEPT_MS = 7 * 86_400_000

export const authCleanupJob = defineJob("auth.cleanup", Schema.Struct({}))

export const cleanupAuth = Effect.gen(function* () {
  const store = yield* AuthStore
  const now = new Date()
  yield* store.deleteExpiredTokens(now)
  yield* store.deleteEndedSessions(new Date(now.getTime() - ENDED_SESSIONS_KEPT_MS))
})
