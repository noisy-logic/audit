/**
 * What a contract handler may see of the HTTP exchange beyond its decoded request: the session
 * headers (client address and cookies, for a provider to act as the browser), the proof header,
 * and cookies to set on the answer. Only the sign-in handlers set cookies.
 */
import { consumeProof } from "@audit/application/auth/reauth"
import { REAUTH_PROOF_HEADER, type ReauthAction } from "@audit/domain/auth/schema"
import { Context, Effect } from "effect"

export interface HttpExchangeShape {
  /** The request's session headers (`sessionHeaders`). */
  readonly headers: Headers
  readonly setCookies: (cookies: ReadonlyArray<string>) => void
}

export class HttpExchange extends Context.Service<HttpExchange, HttpExchangeShape>()(
  "@audit/server/HttpExchange",
) {}

/** The `Reauth-Proof` the request carries, if any. */
export const reauthProof = Effect.map(
  Effect.service(HttpExchange),
  (exchange) => exchange.headers.get(REAUTH_PROOF_HEADER) ?? undefined,
)

/** Hands `value` to the handler's caller, with `setCookies` on the answer. */
export const withCookies = <A>(issued: {
  readonly value: A
  readonly setCookies: ReadonlyArray<string>
}) =>
  Effect.map(Effect.service(HttpExchange), (exchange) => {
    exchange.setCookies(issued.setCookies)
    return issued.value
  })

/** Fails unless the request carries a fresh proof for `action` (`consumeProof`). */
export const requireProof = (action: ReauthAction) =>
  Effect.flatMap(reauthProof, (proof) => consumeProof(proof, action))
