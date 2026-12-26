/**
 * Sign-in credentials v2.1.0 issued, and the checks that this build still honours them, through
 * the HTTP API only. The generator enrols them with v2.1.0's own Better Auth routes and saves what
 * a browser would keep (`auth.json` next to the expectations): TOTP secrets, backup codes, a
 * passkey's key, a trusted-device cookie, a reset token, a session cookie.
 *
 * The people here are outside the visibility snapshot, so adding one changes no expectation there.
 * Each check uses its own client address (`X-Forwarded-For`, with `TRUST_PROXY=true`), as separate
 * browsers would, so the per-address limits on second steps never decide an outcome.
 */
import type { SavedPasskey } from "../../packages/testkit/src/webauthn.ts"
import { SoftPasskey } from "../../packages/testkit/src/webauthn.ts"
import { PASSWORD } from "./assertions.ts"
import { type Reply, Session } from "./client.ts"

/** What v2.1.0 issued, as the browsers that hold it would keep it. */
export interface AuthFixture {
  /** Password, TOTP and backup codes; the first backup code was used in v2.1.0. */
  readonly totp: {
    readonly email: string
    readonly secret: string
    readonly usedBackupCode: string
    readonly backupCodes: ReadonlyArray<string>
  }
  readonly passkey: { readonly email: string; readonly key: SavedPasskey }
  /** TOTP, and a browser trusted after passing it (its `better-auth.trust_device` cookie). */
  readonly trusted: {
    readonly email: string
    readonly secret: string
    readonly address: string
    readonly cookie: string
  }
  /** A password reset link not yet used. */
  readonly reset: { readonly email: string; readonly token: string }
  /** A browser signed in to v2.1.0 (its cookies and address). */
  readonly session: { readonly email: string; readonly address: string; readonly cookie: string }
  /** The deactivated person, holding every one of the credentials above. */
  readonly deactivated: {
    readonly email: string
    readonly secret: string
    readonly backupCode: string
    readonly key: SavedPasskey
    readonly resetToken: string
    readonly address: string
    readonly cookie: string
  }
}

/** The password the reset link sets. */
const RESET_PASSWORD = "fixture password after reset"

const base32Decode = (text: string) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  let bits = 0
  let value = 0
  const out: Array<number> = []
  for (const char of text.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char)
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return new Uint8Array(out)
}

/** The base32 secret of an `otpauth://` URI, as an authenticator app reads it. */
export const totpSecretOf = (uri: string) => {
  const secret = new URL(uri).searchParams.get("secret")
  if (secret === null) throw new Error(`no secret in ${uri}`)
  return secret
}

/** The current 6-digit TOTP code (RFC 6238: HMAC-SHA-1, 30-second step) of a base32 secret. */
export const totpCode = async (secret: string, at = Date.now()) => {
  const counter = new Uint8Array(8)
  new DataView(counter.buffer).setBigUint64(0, BigInt(Math.floor(at / 30_000)))
  const key = await crypto.subtle.importKey(
    "raw",
    base32Decode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  )
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter))
  const offset = (mac[19] ?? 0) & 0x0f
  const view = new DataView(mac.buffer, offset, 4)
  return String((view.getUint32(0) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}

let nextAddress = 0
/** A client address of its own: another /16, so no two checks share a network or a limit. */
const freshAddress = () => {
  nextAddress += 1
  return `10.${100 + (nextAddress % 150)}.${Math.floor(nextAddress / 150)}.7`
}

const ok = (reply: Reply) => reply.status >= 200 && reply.status <= 299
/** One field of a decoded JSON body, or undefined. */
const field = (body: unknown, key: string): unknown =>
  typeof body === "object" && body !== null && key in body
    ? Object.getOwnPropertyDescriptor(body, key)?.value
    : undefined
const tag = (reply: Reply) => field(reply.body, "_tag")
const show = (reply: Reply) => `${reply.status} ${JSON.stringify(reply.body)}`

/** Collects failed expectations, so one run lists every one of them. */
class Findings {
  readonly failures: Array<string> = []
  expect(condition: boolean, what: string, reply?: Reply) {
    if (!condition) this.failures.push(reply === undefined ? what : `${what} (${show(reply)})`)
  }
}

const signedIn = (reply: Reply) => ok(reply) && tag(reply) === "SignedIn"

/** Whether the session reaches the API as its person. */
const reachesApi = async (session: Session) => (await session.send("GET", "/api/me")).status === 200

/** Whether this session's sign-in counted a second factor, as the server reports it. */
const usedSecondFactor = async (session: Session) => {
  const reply = await session.send("GET", "/api/auth/security")
  return ok(reply) && field(reply.body, "sessionSecondFactor") === true
}

const passwordStep = (origin: string, email: string, password = PASSWORD, address?: string) => {
  const session = new Session(origin, email, address ?? freshAddress())
  return session
    .send("POST", "/api/auth/sign-in/email", { email, password })
    .then((reply) => ({ session, reply }))
}

const secondStep = (session: Session, method: "totp" | "backup_code", code: string) =>
  session.send("POST", "/api/auth/sign-in/second-factor", { method, code })

/** Password then a TOTP code; the session when both pass. */
const signInWithTotp = async (origin: string, email: string, secret: string, f: Findings) => {
  const { session, reply } = await passwordStep(origin, email)
  f.expect(tag(reply) === "SecondFactor", `${email}: the password asks for the second step`, reply)
  const second = await secondStep(session, "totp", await totpCode(secret))
  f.expect(signedIn(second), `${email}: password and TOTP sign in`, second)
  return session
}

const signInWithPasskey = async (origin: string, key: SavedPasskey, address = freshAddress()) => {
  const session = new Session(origin, "(passkey)", address)
  const options = await session.send("POST", "/api/auth/sign-in/passkey/options")
  if (!ok(options)) return { session, reply: options }
  const challenge = field(options.body, "challenge")
  const rpId = field(options.body, "rpId")
  if (typeof challenge !== "string") throw new Error(`no passkey challenge: ${show(options)}`)
  const passkey = await SoftPasskey.restore(key)
  // The server refuses a signature counter that does not grow; a restored key does not know how
  // far an earlier check moved it, so the counter follows the clock.
  const response = await passkey.assert(
    { challenge, ...(typeof rpId === "string" ? { rpId } : {}) },
    { origin, counter: Math.floor(Date.now() / 1000) },
  )
  return { session, reply: await session.send("POST", "/api/auth/sign-in/passkey", { response }) }
}

/**
 * Every credential v2.1.0 issued still does what docs/security.md says, and nothing more. Returns
 * the failed expectations; the TOTP person's secret changes (it is turned off and on again), so
 * the new one is returned for the checks after a secret rotation.
 */
export const checkCredentials = async (origin: string, fixture: AuthFixture) => {
  const f = new Findings()
  const { totp, passkey, trusted, reset, session, deactivated } = fixture

  // Password plus TOTP.
  const totpSession = await signInWithTotp(origin, totp.email, totp.secret, f)
  f.expect(await reachesApi(totpSession), `${totp.email}: the TOTP sign-in reaches the API`)
  f.expect(await usedSecondFactor(totpSession), `${totp.email}: the sign-in counts the factor`)

  // Backup codes: an unused one works once; the one used in v2.1.0 never.
  const unused = totp.backupCodes[0] ?? ""
  for (const [code, works, what] of [
    [unused, true, "an unused backup code signs in"],
    [unused, false, "a backup code works only once"],
    [totp.usedBackupCode, false, "the backup code used in v2.1.0 is refused"],
  ] as const) {
    const { session: attempt, reply } = await passwordStep(origin, totp.email)
    f.expect(tag(reply) === "SecondFactor", `${totp.email}: the password asks for the second step`)
    const second = await secondStep(attempt, "backup_code", code)
    f.expect(signedIn(second) === works, `${totp.email}: ${what}`, second)
    if (!works) f.expect(!(await reachesApi(attempt)), `${totp.email}: refused, no session`)
  }

  // A passkey registered in v2.1.0.
  const viaPasskey = await signInWithPasskey(origin, passkey.key)
  f.expect(signedIn(viaPasskey.reply), `${passkey.email}: the passkey signs in`, viaPasskey.reply)
  f.expect(await reachesApi(viaPasskey.session), `${passkey.email}: the passkey reaches the API`)
  f.expect(
    await usedSecondFactor(viaPasskey.session),
    `${passkey.email}: a user-verifying passkey counts as a second factor`,
  )

  // Turning TOTP off and on again, on the person's own security pages.
  const off = await totpSession.send("POST", "/api/auth/builtin/two-factor/disable", {
    password: PASSWORD,
  })
  f.expect(ok(off), `${totp.email}: turning TOTP off works`, off)
  const withoutFactor = await passwordStep(origin, totp.email)
  f.expect(
    signedIn(withoutFactor.reply),
    `${totp.email}: with TOTP off the password alone signs in`,
    withoutFactor.reply,
  )
  const enabled = await totpSession.send("POST", "/api/auth/builtin/two-factor/enable", {
    password: PASSWORD,
  })
  f.expect(ok(enabled), `${totp.email}: turning TOTP on again starts enrolment`, enabled)
  const uri = field(enabled.body, "totpURI")
  let secret = totp.secret
  if (typeof uri === "string") {
    secret = totpSecretOf(uri)
    const verified = await totpSession.send("POST", "/api/auth/builtin/two-factor/verify-totp", {
      code: await totpCode(secret),
    })
    f.expect(ok(verified), `${totp.email}: the new TOTP code completes enrolment`, verified)
    await signInWithTotp(origin, totp.email, secret, f)
  }

  // A trusted device: the password alone signs in on it, and the sign-in counts as a second
  // factor (docs/security.md, "Second factor"). Another browser still gets the second step.
  const trustedBrowser = new Session(origin, trusted.email, trusted.address)
  trustedBrowser.presentCookies(trusted.cookie)
  const onTrusted = await trustedBrowser.send("POST", "/api/auth/sign-in/email", {
    email: trusted.email,
    password: PASSWORD,
  })
  f.expect(
    signedIn(onTrusted),
    `${trusted.email}: the trusted device skips the second step`,
    onTrusted,
  )
  f.expect(
    await usedSecondFactor(trustedBrowser),
    `${trusted.email}: a password on the trusted device counts as a second factor`,
  )
  const elsewhere = await passwordStep(origin, trusted.email)
  f.expect(
    tag(elsewhere.reply) === "SecondFactor",
    `${trusted.email}: another browser still gets the second step`,
    elsewhere.reply,
  )

  // A reset link v2.1.0 sent and nobody used.
  const resetter = new Session(origin, reset.email, freshAddress())
  const resetReply = await resetter.send("POST", "/api/auth/password-reset", {
    token: reset.token,
    password: RESET_PASSWORD,
  })
  f.expect(ok(resetReply), `${reset.email}: the v2.1.0 reset link sets a new password`, resetReply)
  const afterReset = await passwordStep(origin, reset.email, RESET_PASSWORD)
  f.expect(
    signedIn(afterReset.reply),
    `${reset.email}: the new password signs in`,
    afterReset.reply,
  )
  const oldPassword = await passwordStep(origin, reset.email)
  f.expect(!ok(oldPassword.reply), `${reset.email}: the old password is refused`, oldPassword.reply)
  const again = await resetter.send("POST", "/api/auth/password-reset", {
    token: reset.token,
    password: "another password entirely",
  })
  f.expect(!ok(again), `${reset.email}: the reset link works only once`, again)

  // A browser signed in to v2.1.0: everyone signs in once more.
  const oldBrowser = new Session(origin, session.email, session.address)
  oldBrowser.presentCookies(session.cookie)
  const me = await oldBrowser.send("GET", "/api/me")
  f.expect(me.status === 401, `${session.email}: a v2.1.0 session cookie no longer signs in`, me)

  // The deactivated person, by every one of those ways.
  const dan = deactivated
  const byPassword = await passwordStep(origin, dan.email, PASSWORD, dan.address)
  f.expect(
    byPassword.reply.status === 401,
    `${dan.email} (deactivated): the password gets the same 401 as a wrong one`,
    byPassword.reply,
  )
  for (const [method, code] of [
    ["totp", await totpCode(dan.secret)],
    ["backup_code", dan.backupCode],
  ] as const) {
    const second = await secondStep(byPassword.session, method, code)
    f.expect(!ok(second), `${dan.email} (deactivated): a ${method} code is refused`, second)
  }
  f.expect(!(await reachesApi(byPassword.session)), `${dan.email} (deactivated): no session`)
  const danPasskey = await signInWithPasskey(origin, dan.key)
  f.expect(
    !ok(danPasskey.reply),
    `${dan.email} (deactivated): the passkey is refused`,
    danPasskey.reply,
  )
  f.expect(
    !(await reachesApi(danPasskey.session)),
    `${dan.email} (deactivated): no passkey session`,
  )
  const danReset = await new Session(origin, dan.email, freshAddress()).send(
    "POST",
    "/api/auth/password-reset",
    { token: dan.resetToken, password: RESET_PASSWORD },
  )
  f.expect(!ok(danReset), `${dan.email} (deactivated): the reset link is refused`, danReset)
  const afterDanReset = await passwordStep(origin, dan.email, RESET_PASSWORD)
  f.expect(
    !ok(afterDanReset.reply),
    `${dan.email} (deactivated): no password from the reset link signs in`,
    afterDanReset.reply,
  )
  const danBrowser = new Session(origin, dan.email, dan.address)
  danBrowser.presentCookies(dan.cookie)
  const danMe = await danBrowser.send("GET", "/api/me")
  f.expect(danMe.status === 401, `${dan.email} (deactivated): the old session is refused`, danMe)

  return { failures: f.failures, totpSecret: secret }
}

/**
 * After `audit rotate-secret`: the TOTP secrets v2.1.0 sealed, and the one this build sealed when
 * TOTP was turned on again, still give working codes. A trusted-device cookie is signed with the
 * old secret, so that browser is asked for the second step again.
 */
export const checkAfterRotation = async (
  origin: string,
  fixture: AuthFixture,
  totpSecret: string,
) => {
  const f = new Findings()
  for (const [email, secret] of [
    [fixture.trusted.email, fixture.trusted.secret],
    [fixture.totp.email, totpSecret],
  ] as const) {
    const session = await signInWithTotp(origin, email, secret, f)
    f.expect(await reachesApi(session), `${email}: TOTP signs in after the secret rotation`)
  }
  const trustedBrowser = new Session(origin, fixture.trusted.email, fixture.trusted.address)
  trustedBrowser.presentCookies(fixture.trusted.cookie)
  const onTrusted = await trustedBrowser.send("POST", "/api/auth/sign-in/email", {
    email: fixture.trusted.email,
    password: PASSWORD,
  })
  f.expect(
    tag(onTrusted) === "SecondFactor",
    `${fixture.trusted.email}: after the rotation the trusted device gets the second step again`,
    onTrusted,
  )
  const viaPasskey = await signInWithPasskey(origin, fixture.passkey.key)
  f.expect(signedIn(viaPasskey.reply), `${fixture.passkey.email}: the passkey still signs in`)
  return f.failures
}
