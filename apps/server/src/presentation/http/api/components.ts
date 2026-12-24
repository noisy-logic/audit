/** Handlers for the `components` and `componentsAdmin` API groups. */
import * as components from "@audit/application/components/commands"
import { RateLimiter } from "@audit/application/shared/rate-limiter"
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

/**
 * Runs a change the owner confirms with their password. A refused confirmation counts against
 * the caller, and once too many were refused the password is not even checked: a stolen session
 * must not be able to guess the owner's password here, where the sign-in lockout does not apply.
 */
export const withReauthLimit = <A, E, R>(change: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const limiter = yield* RateLimiter
    const key = actorUserId(yield* CurrentActor) ?? "system"
    yield* limiter.peek("reauth", key)
    return yield* change.pipe(
      Effect.tapError((error) =>
        typeof error === "object" && error !== null && "_tag" in error && error._tag === "Forbidden"
          ? limiter.check("reauth", key).pipe(Effect.ignore)
          : Effect.void,
      ),
    )
  })

export const componentsHandlers: GroupHandlers<"components", ServerServices> = {
  enabled: () => components.enabledComponents,
}

export const componentsAdminHandlers: GroupHandlers<"componentsAdmin", ServerServices> = {
  list: () => components.listComponents,
  install: ({ payload }) => withReauthLimit(components.installBundled(payload.file, payload)),
  enable: ({ params, payload }) => withReauthLimit(components.enableComponent(params.id, payload)),
  disable: ({ params }) => components.disableComponent(params.id),
  uninstall: ({ params }) => components.uninstallComponent(params.id),
  purge: ({ params, payload }) => components.purgeComponent(params.id, payload.confirm),
}
