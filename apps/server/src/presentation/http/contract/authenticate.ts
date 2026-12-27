import type { RequestMetaShape } from "@audit/application/request"
import { type AuthUnavailable, Unauthorized } from "@audit/domain/errors"
import { Effect } from "effect"
import type { Context } from "hono"
import { type ResolvedSession, Sessions } from "@audit/application/identity/sessions"
import type { AppEnv } from "../env.ts"

/** Where a session still waiting on its second factor may go: the person's own settings. */
const SECOND_FACTOR_GROUPS: ReadonlySet<string> = new Set(["me", "authSession"])
/** Where a recovery session may go: the auth settings, and what they need. */
const RECOVERY_GROUPS: ReadonlySet<string> = new Set(["me", "authSession", "authAdmin"])

/** Resolves the session cookie into the acting user, limited by what the session may reach. */
export const authenticate = (
  group: string,
  headers: Headers,
): Effect.Effect<ResolvedSession, Unauthorized | AuthUnavailable, Sessions> =>
  Effect.gen(function* () {
    const sessions = yield* Sessions
    const resolved = yield* sessions.resolve(headers)
    if (resolved.twoFactorRequired && !SECOND_FACTOR_GROUPS.has(group)) {
      return yield* new Unauthorized({ message: "two_factor_required" })
    }
    if (resolved.scope === "recovery" && !RECOVERY_GROUPS.has(group)) {
      return yield* new Unauthorized({ message: "recovery_session" })
    }
    return resolved
  })

/** Where the request came from, recorded with every audit entry it causes. */
export const requestMeta = (c: Context<AppEnv>): RequestMetaShape => {
  const ip = c.var.clientIp
  const userAgent = c.req.header("user-agent")
  return {
    ...(ip === undefined ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
    requestId: c.var.requestId,
  }
}
