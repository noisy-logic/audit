/**
 * The built-in sign-in provider: Better Auth in this process, with passwords, passkeys, TOTP and
 * backup codes, password resets and the breached-password check, behind the `AuthProvider`
 * contract. Its subjects are the account ids of the shared `user` table, its issuer is `audit`.
 *
 * Core drives every sign-in through Better Auth's own handler (its rate limits, plugins and
 * two-factor flow run as before) and then writes core's session; Better Auth keeps its own
 * session, bound to the browser by better-auth-scjwt (`dynamic`), for the person's own security
 * pages under `/api/auth/builtin/*`. Core ends that session whenever it ends its own.
 *
 * Changes the person makes on those pages (second factor, passkeys, password) are written to the
 * audit trail through the application's trail writer, on its own connection, after Better Auth
 * committed them: Better Auth's adapter only reaches its own tables.
 */
import type {
  AuthProvider,
  ProvenIdentity,
  ProviderRequest,
  SignInStep,
} from "@audit/application/auth/provider"
import type { AuthCipherShape } from "@audit/application/identity/ports"
import { RESET_IDENTIFIER_PREFIX, resetIdentifier } from "@audit/application/identity/reset-token"
import type { AppConfigShape } from "@audit/application/shared/config"
import { sha256Hex } from "@audit/application/shared/tokens"
import * as authSchema from "@audit/db/auth-schema"
import { BUILTIN_ISSUER, BUILTIN_PROVIDER } from "@audit/domain/auth/schema"
import { AuthUnavailable, ValidationError } from "@audit/domain/errors"
import { passkey } from "@better-auth/passkey"
import { createOTP } from "@better-auth/utils/otp"
import { betterAuth } from "better-auth"
import { drizzleAdapter } from "better-auth/adapters/drizzle"
import { APIError, createAuthMiddleware } from "better-auth/api"
import { twoFactor } from "better-auth/plugins"
import { scjwt } from "better-auth-scjwt"
import { SQL } from "bun"
import { and, defineRelations, eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sql"
import { Effect, Redacted } from "effect"
import { hashPassword, verifyPassword } from "../passwords/argon2.ts"

/** Where Better Auth is mounted; its pages for the signed-in person live below it. */
export const BUILTIN_BASE_PATH = "/api/auth/builtin"

/** The digits and period the two-factor plugin is configured with. */
const TOTP = { digits: 6, period: 30 } as const

/** Answer header the passkey plugin's hook sets when the authenticator verified the person. */
const USER_VERIFIED_HEADER = "x-audit-user-verified"

/**
 * The only browser cookies the sign-in steps read: a trusted device and the passkey challenge.
 * Never a session: with one, Better Auth treats a second step as "already signed in" and skips its
 * attempt limits, so a leftover cookie plus a guessed code would sign in.
 */
const SIGN_IN_COOKIE = /^(?:__Secure-)?better-auth\.(?:trust_device|better-auth-passkey)$/

/**
 * Better Auth's pending second step. It never reaches the browser: it is the step's `state`, which
 * core keeps sealed with the account it is for, and it comes back only through core.
 */
const TWO_FACTOR_COOKIE = /^(?:__Secure-)?better-auth\.two_factor=/

/** The browser's sign-in cookies, plus the pending second step (`name=value`) when there is one. */
const signInCookies = (header: string, step: string | undefined) =>
  [
    ...header
      .split(";")
      .map((pair) => pair.trim())
      .filter((pair) => SIGN_IN_COOKIE.test(pair.slice(0, pair.indexOf("=")))),
    ...(step === undefined ? [] : [step]),
  ].join("; ")

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}

/**
 * Reset rows are stored under the hash of their token (see resetIdentifier), so the token Better
 * Auth receives is hashed here before it looks the row up.
 */
const hashResetToken = (ctx: { readonly body?: unknown; readonly query?: unknown }) => {
  const body = recordOf(ctx.body)
  if (typeof body.token === "string") {
    return { context: { body: { ...body, token: sha256Hex(body.token) } } }
  }
  const query = recordOf(ctx.query)
  if (typeof query.token === "string") {
    return { context: { query: { ...query, token: sha256Hex(query.token) } } }
  }
  return undefined
}

/** Upper bound of Better Auth's own session; core's session decides (`Sessions`). */
const SESSION_EXPIRES_IN_SECONDS = 365 * 86_400

/** One audit entry from the provider's own pages. */
export interface TrailWriterEntry {
  readonly actor: { readonly userId: string }
  readonly action: string
  readonly entityId: string
  readonly entityType: string
  readonly meta?: { readonly ip?: string; readonly userAgent?: string }
}

export type TrailWriter = (entry: TrailWriterEntry) => Promise<void>

export interface BuiltinOptions {
  readonly config: AppConfigShape
  /** The request header the HTTP layer stamps the client address into. */
  readonly clientIpHeader: string
  readonly trail: TrailWriter
  /** Sends the password reset link through the notification mail service. */
  readonly sendResetPassword: (input: {
    userId: string
    email: string
    url: string
  }) => Promise<void>
  /** Returns the refusal message for a password the workspace rejects, or null when it passes. */
  readonly checkPassword: (password: string) => Promise<string | null>
  /** Decrypts TOTP secrets as Better Auth stores them. */
  readonly cipher: AuthCipherShape
}

/**
 * The person's own pages, with the audit action each successful call records. Anything else under
 * the base path answers 404: signing in, out and resetting go through core.
 */
const SELF_SERVICE: Record<string, string | null> = {
  "/get-session": null,
  "/two-factor/get-totp-uri": null,
  "/two-factor/view-backup-codes": null,
  "/two-factor/enable": "auth.two_factor_enrollment_started",
  "/two-factor/verify-totp": "auth.two_factor_verified",
  "/two-factor/disable": "auth.two_factor_disabled",
  "/two-factor/generate-backup-codes": "auth.backup_codes_regenerated",
  "/passkey/generate-register-options": null,
  "/passkey/verify-registration": "auth.passkey_added",
  "/passkey/list-user-passkeys": null,
  "/passkey/update-passkey": null,
  "/passkey/delete-passkey": "auth.passkey_removed",
  "/change-password": "auth.password_changed",
}

/** Pages that add a second factor. */
const ENROLMENT: Partial<Record<string, true>> = {
  "/two-factor/enable": true,
  "/passkey/generate-register-options": true,
  "/passkey/verify-registration": true,
}

const requestMeta = (headers: Headers, clientIpHeader: string) => {
  const userAgent = headers.get("user-agent")
  const ip = headers.get(clientIpHeader)
  return { ...(userAgent ? { userAgent } : {}), ...(ip ? { ip } : {}) }
}

export interface BuiltinProvider {
  readonly provider: AuthProvider
  readonly close: () => Promise<void>
}

export const makeBuiltinProvider = (options: BuiltinOptions): BuiltinProvider => {
  const { config } = options
  const client = new SQL(Redacted.value(config.databaseUrl), { max: 4 })
  const db = drizzle({ client, relations: defineRelations(authSchema) })
  const secure = config.url.protocol === "https:"

  const auth = betterAuth({
    appName: "audit",
    baseURL: config.url.origin,
    basePath: BUILTIN_BASE_PATH,
    secret: Redacted.value(config.secretKey),
    trustedOrigins: [config.url.origin],
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      // Accounts are created by setup and invites, never by public sign-up.
      disableSignUp: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }) => {
        // Links straight to the app; Better Auth's own link would look up the raw token.
        const url = new URL(`/reset-password?token=${token}`, config.url).toString()
        await options.sendResetPassword({ userId: user.id, email: user.email, url })
      },
      minPasswordLength: 10,
      password: {
        hash: hashPassword,
        verify: ({ hash, password }) => verifyPassword(password, hash),
      },
    },
    session: {
      expiresIn: SESSION_EXPIRES_IN_SECONDS,
      disableSessionRefresh: true,
    },
    advanced: {
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, secure, sameSite: "lax" },
      database: { generateId: () => Bun.randomUUIDv7() },
      // The client-ip middleware sets this header from the socket or the trusted proxy.
      ipAddress: { ipAddressHeaders: [options.clientIpHeader] },
    },
    // Core limits sign-ins, second steps and reset requests for every provider; these stay as a
    // second fence for the same calls.
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      storage: "database",
      customRules: {
        // Core counts these first with the same allowance; Better Auth's own default for sign-in
        // paths (3 in 10 s) would refuse people behind one office address.
        "/sign-in/email": { window: 60, max: config.signInPerIpPerMinute },
        "/passkey/verify-authentication": { window: 60, max: config.signInPerIpPerMinute },
        "/two-factor/verify-totp": { window: 60, max: 5 },
        "/two-factor/verify-backup-code": { window: 60, max: 5 },
        "/reset-password": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 5 },
      },
    },
    databaseHooks: {
      verification: {
        create: {
          before: async (row) => {
            if (!row.identifier.startsWith(RESET_IDENTIFIER_PREFIX)) return undefined
            const token = row.identifier.slice(RESET_IDENTIFIER_PREFIX.length)
            return { data: { ...row, identifier: resetIdentifier(token) } }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Core checks a reset's new password before it gets here; a changed password is checked
        // here, on the person's own page.
        if (ctx.path === "/change-password") {
          const password = recordOf(ctx.body).newPassword
          if (typeof password === "string") {
            const refusal = await options.checkPassword(password)
            if (refusal !== null) throw new APIError("BAD_REQUEST", { message: refusal })
          }
        }
        if (ctx.path === "/reset-password") return hashResetToken(ctx)
      }),
    },
    plugins: [
      // First: its before-hook turns the presented JWT into the session the other plugins read. The
      // session row stays authoritative, so deleting it signs the browser out at once.
      // `dynamic` accepts a new network or a new user agent, but not both at once.
      scjwt({ fingerprint: { mode: "dynamic" } }),
      twoFactor({ issuer: "audit", totpOptions: TOTP }),
      passkey({
        rpID: config.url.hostname,
        rpName: "audit",
        origin: config.url.origin,
        authentication: {
          afterVerification: async ({ ctx, verification }) => {
            if (verification.authenticationInfo.userVerified) {
              ctx.setHeader(USER_VERIFIED_HEADER, "1")
            }
          },
        },
      }),
    ],
  })

  /** The cause (SQL, parameters) goes to the log only; the answer says nothing about it. */
  const unavailable = (cause: unknown) => {
    Effect.runFork(Effect.logError("the built-in sign-in failed", cause))
    return new AuthUnavailable({ message: "The built-in sign-in is not available right now" })
  }

  /** Calls Better Auth's handler as the browser would, with the request's cookies and address. */
  const call = (
    method: "GET" | "POST",
    path: string,
    request: ProviderRequest,
    body?: Record<string, unknown>,
    step?: string,
  ) =>
    Effect.tryPromise({
      try: async () => {
        const headers = new Headers(request.headers)
        const cookies = signInCookies(headers.get("cookie") ?? "", step)
        if (cookies === "") headers.delete("cookie")
        else headers.set("cookie", cookies)
        headers.set("origin", config.url.origin)
        headers.delete("content-length")
        if (body !== undefined) headers.set("content-type", "application/json")
        else headers.delete("content-type")
        const response = await auth.handler(
          new Request(new URL(`${BUILTIN_BASE_PATH}${path}`, config.url).toString(), {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
        )
        const text = await response.text()
        const json = text === "" ? null : (JSON.parse(text) as unknown)
        return { response, json: recordOf(json), raw: json }
      },
      catch: unavailable,
    }).pipe(
      Effect.filterOrFail(
        (result) => result.response.status < 500,
        (result) => unavailable(`status ${result.response.status}`),
      ),
    )

  /** A refused step: Better Auth's own limit (429) checked nothing, so it is no wrong password. */
  const refused = (response: Response): SignInStep =>
    response.status === 429
      ? {
          _tag: "Limited",
          retryAfterSeconds:
            Number(
              response.headers.get("x-retry-after") ?? response.headers.get("retry-after") ?? 60,
            ) || 60,
        }
      : { _tag: "Invalid" }

  const userRow = (userId: string) =>
    Effect.tryPromise({
      try: async () => {
        const [row] = await db
          .select({
            id: authSchema.user.id,
            email: authSchema.user.email,
            name: authSchema.user.name,
            twoFactorEnabled: authSchema.user.twoFactorEnabled,
            emailProvenAt: authSchema.user.emailProvenAt,
          })
          .from(authSchema.user)
          .where(eq(authSchema.user.id, userId))
        return row
      },
      catch: unavailable,
    })

  const sessionId = (token: string) =>
    Effect.tryPromise({
      try: async () => {
        const [row] = await db
          .select({ id: authSchema.session.id })
          .from(authSchema.session)
          .where(eq(authSchema.session.token, token))
        return row?.id ?? null
      },
      catch: unavailable,
    })

  /**
   * The identity behind a session Better Auth just created. `mfaAt` is set when the sign-in passed
   * a second factor: the TOTP or backup code step, a user-verifying passkey, or a password on a
   * device the person trusted after passing one.
   */
  const proven = (
    result: { readonly response: Response; readonly json: Record<string, unknown> },
    secondFactor: "passed" | "enrolled" | "none",
  ) =>
    Effect.gen(function* () {
      const user = recordOf(result.json.user)
      const session = recordOf(result.json.session)
      const token =
        typeof result.json.token === "string"
          ? result.json.token
          : typeof session.token === "string"
            ? session.token
            : null
      if (typeof user.id !== "string" || token === null) return { _tag: "Invalid" } as SignInStep
      const row = yield* userRow(user.id)
      if (row === undefined) return { _tag: "Invalid" } as SignInStep
      const mfa =
        secondFactor === "passed" || (secondFactor === "enrolled" && row.twoFactorEnabled === true)
      const identity: ProvenIdentity = {
        issuer: BUILTIN_ISSUER,
        subject: row.id,
        email: row.email,
        emailVerified: row.emailProvenAt !== null,
        name: row.name,
        mfaAt: mfa ? new Date() : null,
        sessionRef: yield* sessionId(token),
      }
      return {
        _tag: "Proven",
        identity,
        setCookies: result.response.headers.getSetCookie(),
      } as SignInStep
    })

  const verifyTotp = (userId: string, code: string) =>
    Effect.gen(function* () {
      const [row] = yield* Effect.promise(() =>
        db
          .select({ secret: authSchema.twoFactor.secret })
          .from(authSchema.twoFactor)
          .where(
            and(eq(authSchema.twoFactor.userId, userId), eq(authSchema.twoFactor.verified, true)),
          ),
      )
      if (row === undefined) return null
      const secret = yield* options.cipher.decrypt(row.secret)
      return yield* Effect.promise(() => createOTP(secret, TOTP).verify(code))
    })

  const credentialHash = (userId: string) =>
    Effect.promise(() =>
      db
        .select({ hash: authSchema.account.password })
        .from(authSchema.account)
        .where(
          and(
            eq(authSchema.account.userId, userId),
            eq(authSchema.account.providerId, "credential"),
          ),
        ),
    ).pipe(Effect.map(([row]) => row?.hash ?? null))

  const provider: AuthProvider = {
    id: BUILTIN_PROVIDER,
    label: "audit",
    fields: [],
    configure: (settings) =>
      Object.keys(settings).length === 0
        ? Effect.succeed({ settings: {}, issuer: BUILTIN_ISSUER })
        : Effect.fail(
            new ValidationError({
              message: "The built-in provider has no settings",
              field: "settings",
            }),
          ),
    describe: () => ({
      methods: [
        {
          _tag: "Credentials",
          fields: [
            { name: "email", kind: "email", autocomplete: "username" },
            { name: "password", kind: "password", autocomplete: "current-password" },
          ],
          passwordReset: true,
        },
        { _tag: "Passkey" },
      ],
      secondFactor: ["totp", "backup_code"],
    }),
    reportsMfa: true,

    signInCredentials: (input, _settings, request) =>
      Effect.gen(function* () {
        const result = yield* call("POST", "/sign-in/email", request, {
          email: input.email,
          password: input.password,
        })
        if (!result.response.ok) return refused(result.response)
        if (result.json.twoFactorRedirect === true) {
          const step = result.response.headers
            .getSetCookie()
            .find((cookie) => TWO_FACTOR_COOKIE.test(cookie))
          if (step === undefined) return yield* unavailable("no pending second step")
          return {
            _tag: "SecondFactor",
            methods: ["totp", "backup_code"],
            state: step.split(";")[0]!,
            // Its accounts are this app's: the address typed already names the person.
            subject: null,
          } as SignInStep
        }
        // A device trusted after a second factor skips the step: the factor still counts.
        return yield* proven(result, "enrolled")
      }),
    secondFactor: (input, request) =>
      Effect.gen(function* () {
        const path =
          input.method === "totp" ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code"
        const result = yield* call(
          "POST",
          path,
          request,
          { code: input.code, trustDevice: input.trustDevice },
          input.state,
        )
        if (!result.response.ok) return refused(result.response)
        return yield* proven(result, "passed")
      }),
    passkeyOptions: (request) =>
      Effect.gen(function* () {
        const result = yield* call("GET", "/passkey/generate-authenticate-options", request)
        if (!result.response.ok) return yield* unavailable(`status ${result.response.status}`)
        return { options: result.raw, setCookies: result.response.headers.getSetCookie() }
      }),
    signInPasskey: (response, request) =>
      Effect.gen(function* () {
        const result = yield* call("POST", "/passkey/verify-authentication", request, { response })
        if (!result.response.ok) return refused(result.response)
        const verified = result.response.headers.get(USER_VERIFIED_HEADER) === "1"
        return yield* proven(result, verified ? "passed" : "none")
      }),

    reauthenticate: (subject, proof) =>
      Effect.gen(function* () {
        const hash = yield* credentialHash(subject)
        // A code stands in for the password only where there is no password: with one, it would
        // trade the password for a six-digit search.
        if (hash !== null) {
          if (proof.password === undefined || proof.password.length === 0) {
            return "needs_password" as const
          }
          const ok = yield* Effect.promise(() => verifyPassword(proof.password ?? "", hash))
          return ok ? ("ok" as const) : ("wrong" as const)
        }
        if (proof.code === undefined) return "unavailable" as const
        const ok = yield* verifyTotp(subject, proof.code)
        if (ok === null) return "unavailable" as const
        return ok ? ("ok" as const) : ("wrong" as const)
      }),
    requestPasswordReset: (email, request) =>
      Effect.asVoid(call("POST", "/request-password-reset", request, { email })),
    resetPassword: (token, password, request) =>
      Effect.gen(function* () {
        const [row] = yield* Effect.promise(() =>
          db
            .select({ userId: authSchema.verification.value })
            .from(authSchema.verification)
            .where(eq(authSchema.verification.identifier, resetIdentifier(token))),
        )
        if (row === undefined) return null
        const result = yield* call("POST", "/reset-password", request, {
          token,
          newPassword: password,
        })
        return result.response.ok ? row.userId : null
      }),
    selfService: {
      path: BUILTIN_BASE_PATH,
      changePassword: true,
      secondFactor: true,
      passkeys: true,
      handle: (request, session) =>
        Effect.gen(function* () {
          const path = new URL(request.url).pathname.slice(BUILTIN_BASE_PATH.length)
          const action = SELF_SERVICE[path]
          if (action === undefined || session.sessionRef === null) {
            return { response: new Response(null, { status: 404 }) }
          }
          // The provider's session must be the one behind core's: never someone else's cookie.
          const own = yield* Effect.tryPromise({
            try: () =>
              auth.api.getSession({ headers: request.headers, query: { disableRefresh: true } }),
            catch: unavailable,
          })
          if (own?.session.id !== session.sessionRef || own.user.id !== session.subject) {
            return { response: new Response(null, { status: 401 }) }
          }
          // Someone who has a second factor uses it first: a session without one (a password
          // alone, a passkey that did not verify the person) cannot add a new factor that would
          // then count as passing.
          if (!session.secondFactorPassed && ENROLMENT[path] === true) {
            const row = yield* userRow(session.subject)
            const keys = yield* Effect.tryPromise({
              try: () =>
                db
                  .select({ id: authSchema.passkey.id })
                  .from(authSchema.passkey)
                  .where(eq(authSchema.passkey.userId, session.subject))
                  .limit(1),
              catch: unavailable,
            })
            if (row?.twoFactorEnabled === true || keys.length > 0) {
              return {
                response: Response.json(
                  {
                    code: "SECOND_FACTOR_FIRST",
                    message: "Confirm with your second factor before adding another one",
                  },
                  { status: 403 },
                ),
              }
            }
          }
          const body =
            request.method === "POST"
              ? recordOf(
                  yield* Effect.promise(() =>
                    request
                      .clone()
                      .json()
                      .catch(() => null),
                  ),
                )
              : {}
          const response = yield* Effect.tryPromise({
            try: () => auth.handler(request),
            catch: unavailable,
          })
          if (!response.ok) {
            // A wrong password on these pages is a guess like any other: core counts it.
            const failure = recordOf(
              yield* Effect.promise(() =>
                response
                  .clone()
                  .json()
                  .catch(() => null),
              ),
            )
            return failure.code === "INVALID_PASSWORD"
              ? { response, passwordRefused: true }
              : { response }
          }
          // Enrolment and a changed password make Better Auth replace its session: core follows
          // the new one, so signing out or expiring still ends it and these pages keep working.
          const replaced = response.headers
            .getSetCookie()
            .map((cookie) => cookie.split(";")[0] ?? "")
            .filter((pair) => /^(?:__Secure-)?better-auth\.session_token=./.test(pair))
          const renewed =
            replaced.length === 0
              ? null
              : yield* Effect.tryPromise({
                  try: () => {
                    const headers = new Headers(request.headers)
                    headers.set("cookie", replaced.join("; "))
                    return auth.api.getSession({ headers, query: { disableRefresh: true } })
                  },
                  catch: unavailable,
                })
          const sessionRef =
            renewed !== null && renewed.session.id !== session.sessionRef
              ? { sessionRef: renewed.session.id }
              : {}
          if (action === null) return { response, ...sessionRef }
          yield* Effect.promise(() =>
            options.trail({
              actor: { userId: session.subject },
              action,
              entityId: session.subject,
              entityType: "user",
              meta: requestMeta(request.headers, options.clientIpHeader),
            }),
          )
          return {
            response,
            ...sessionRef,
            ...(path === "/two-factor/verify-totp" ? { secondFactorPassed: true } : {}),
            ...(path === "/two-factor/disable" ? { secondFactorRemoved: true } : {}),
            ...(path === "/change-password"
              ? { passwordChanged: { endOtherSessions: body.revokeOtherSessions === true } }
              : {}),
          }
        }),
    },
    sessionExists: (sessionRef) =>
      Effect.tryPromise({
        try: () =>
          db
            .select({ id: authSchema.session.id })
            .from(authSchema.session)
            .where(eq(authSchema.session.id, sessionRef)),
        catch: unavailable,
      }).pipe(Effect.map((rows) => rows.length > 0)),
    endSession: (sessionRef) =>
      Effect.tryPromise({
        try: () => db.delete(authSchema.session).where(eq(authSchema.session.id, sessionRef)),
        catch: unavailable,
      }).pipe(Effect.asVoid),
    listSubjects: () =>
      Effect.tryPromise({
        try: () =>
          db
            .select({
              subject: authSchema.user.id,
              email: authSchema.user.email,
              provenAt: authSchema.user.emailProvenAt,
            })
            .from(authSchema.user),
        catch: unavailable,
      }).pipe(
        Effect.map((rows) =>
          rows.map((row) => ({
            subject: row.subject,
            email: row.email,
            emailVerified: row.provenAt !== null,
          })),
        ),
      ),
  }

  return { provider, close: () => client.close() }
}
