/**
 * Pre-login state core keeps in the browser: JSON sealed under the server secret, so the browser
 * can neither read nor change it, and nothing sealed for one purpose opens for another.
 */
import { Effect, Redacted } from "effect"
import { AppConfig } from "../shared/config.ts"
import { Secrets } from "../shared/secrets.ts"
import { cookieValues, serializeCookie } from "./cookies.ts"

/** `Set-Cookie` for `value`, sealed for `purpose`. */
export const sealedCookie = (
  name: string,
  purpose: string,
  value: unknown,
  maxAgeSeconds: number,
) =>
  Effect.gen(function* () {
    const sealed = yield* (yield* Secrets).seal(purpose, JSON.stringify(value))
    return serializeCookie(
      (yield* AppConfig).url,
      name,
      `${sealed.nonce}.${sealed.ciphertext}`,
      maxAgeSeconds,
    )
  })

/** Every value of cookie `name` in `headers` that this server sealed for `purpose`, opened. */
export const openSealedCookies = <A>(headers: Headers, name: string, purpose: string) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets
    const opened: Array<A> = []
    for (const value of cookieValues(headers, name)) {
      const [nonce, ciphertext] = value.split(".")
      if (nonce === undefined || ciphertext === undefined) continue
      const plain = yield* secrets.open(purpose, { nonce, ciphertext }).pipe(
        Effect.map((text) => JSON.parse(Redacted.value(text)) as A),
        // Not sealed by this server (or under another secret): not ours.
        Effect.catchDefect(() => Effect.succeed(null)),
      )
      if (plain !== null) opened.push(plain)
    }
    return opened
  })
