/**
 * Writes audit entries from outside the command layer: the built-in provider's own pages.
 */
import { CurrentActor } from "@audit/domain/actor"
import type { UserId } from "@audit/domain/ids"
import { Authz } from "@audit/application/authz"
import { RequestMeta } from "@audit/application/request"
import type { Secrets } from "@audit/application/shared/secrets"
import { type TrailStore, writeTrail } from "@audit/application/trail"
import type { TrailWriter } from "@audit/infrastructure/auth/builtin"
import { Effect, type ManagedRuntime } from "effect"

export const makeTrailWriter =
  (runtime: ManagedRuntime.ManagedRuntime<Authz | Secrets | TrailStore, unknown>): TrailWriter =>
  (entry) =>
    runtime.runPromise(
      Effect.gen(function* () {
        const authz = yield* Authz
        const userId = entry.actor.userId as UserId
        const role = yield* authz.workspaceRole(userId)
        yield* writeTrail({
          action: entry.action,
          entityId: entry.entityId as UserId,
          entityType: entry.entityType,
        }).pipe(
          Effect.provideService(CurrentActor, { _tag: "user", userId, role: role ?? "guest" }),
          Effect.provideService(RequestMeta, entry.meta ?? {}),
        )
      }),
    )
