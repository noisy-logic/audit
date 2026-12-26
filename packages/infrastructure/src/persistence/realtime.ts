/**
 * Lookups for realtime presence: display names.
 */
import { RealtimeReads } from "@audit/application/realtime/ports"
import { userProfiles } from "@audit/db/schema"
import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"

export const RealtimeReadsLive = Layer.effect(
  RealtimeReads,
  Effect.gen(function* () {
    const db = yield* Db
    return RealtimeReads.of({
      findDisplayName: (userId) =>
        db
          .select({ name: userProfiles.displayName })
          .from(userProfiles)
          .where(eq(userProfiles.userId, userId))
          .pipe(
            Effect.map((rows) => rows[0]?.name),
            Effect.orDie,
          ),
    })
  }),
)
