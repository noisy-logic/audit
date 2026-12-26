/**
 * A component's sign-in provider (`host.auth.provider`) as the application's `AuthProvider`: its
 * promises and plain data in, core's effects and types out. Every call is time limited; one that
 * throws or passes the limit is `AuthUnavailable` (a 503) with a generic message, its cause only in
 * the server log.
 *
 * Two things the component never has to keep itself:
 * - the provider's session reference is sealed under the server secret before core stores it, so
 *   a token of the company's server is never kept in the clear;
 * - a pending second step's `state` travels in a sealed cookie of the app's own, valid 10 minutes,
 *   so nothing of the provider's reaches the browser readable.
 */
import {
  CLIENT_IP_HEADER,
  CLIENT_PLATFORM_HEADER,
  cookieValues,
  flowCookieName,
  serializeCookie,
  sessionCookieName,
  stepCookieName,
} from "@audit/application/auth/cookies"
import type {
  AuthProvider,
  ProvenIdentity,
  ProviderRequest,
  ProviderSettings,
  SignInStep,
} from "@audit/application/auth/provider"
import type { SecretsShape } from "@audit/application/shared/secrets"
import type {
  AuthIdentity,
  AuthProviderDefinition,
  AuthRequest,
  AuthSettings,
  AuthStep,
} from "@audit/component-sdk/server"
import type { SignInMethod } from "@audit/domain/auth/schema"
import { AuthUnavailable, ValidationError } from "@audit/domain/errors"
import { Effect, Redacted } from "effect"
import { messageOf, withTimeout } from "./limits.ts"

const STEP_SECONDS = 600

const UNAVAILABLE = "The sign-in provider is not answering"

export interface ComponentProviderOptions {
  readonly componentId: string
  readonly definition: AuthProviderDefinition
  /** The app's public URL, for its cookies. */
  readonly url: URL
  readonly secrets: SecretsShape
  /** Each call's time limit. */
  readonly timeoutMs: number
  /** Whether the component stopped: its provider then answers unavailable. */
  readonly closed: () => boolean
  readonly warn: (message: string, details?: unknown) => void
}

const asSettings = (settings: ProviderSettings) => settings as AuthSettings

export const componentAuthProvider = (options: ComponentProviderOptions): AuthProvider => {
  const { componentId, definition, url, secrets } = options
  const refPurpose = `auth-session:${componentId}`
  const stepPurpose = `auth-step:${componentId}`
  const ownCookies = new Set([sessionCookieName(url), flowCookieName(url), stepCookieName(url)])

  /** The component's promise, time limited; a throw or a timeout means unavailable. */
  const call = <A>(what: string, work: () => Promise<A>) =>
    Effect.tryPromise({
      try: () =>
        options.closed()
          ? Promise.reject(new Error(`${componentId} has stopped`))
          : withTimeout(work, options.timeoutMs, what),
      catch: (error) => {
        options.warn(`Sign-in provider ${what} failed`, messageOf(error))
        return new AuthUnavailable({ message: UNAVAILABLE })
      },
    })

  const seal = (purpose: string, value: string) =>
    Effect.map(secrets.seal(purpose, value), (sealed) => `${sealed.nonce}.${sealed.ciphertext}`)

  /** A sealed value, or null when it is not one of ours (or not under this secret). */
  const open = (purpose: string, value: string) => {
    const [nonce, ciphertext] = value.split(".")
    return nonce === undefined || ciphertext === undefined
      ? Effect.succeed(null)
      : secrets.open(purpose, { nonce, ciphertext }).pipe(
          Effect.map(Redacted.value),
          Effect.catchDefect(() => Effect.succeed(null)),
        )
  }

  const requestOf = (request: ProviderRequest): AuthRequest => ({
    ip: request.headers.get(CLIENT_IP_HEADER),
    userAgent: request.headers.get("user-agent"),
    platform: request.headers.get(CLIENT_PLATFORM_HEADER),
    cookie: (name) => (ownCookies.has(name) ? undefined : cookieValues(request.headers, name)[0]),
  })

  const identityOf = (identity: AuthIdentity) =>
    Effect.gen(function* () {
      if (
        typeof identity?.issuer !== "string" ||
        typeof identity.subject !== "string" ||
        identity.subject === ""
      ) {
        options.warn("Sign-in provider answered an identity without issuer or subject")
        return yield* new AuthUnavailable({ message: UNAVAILABLE })
      }
      const proven: ProvenIdentity = {
        issuer: identity.issuer,
        subject: identity.subject,
        email: identity.email ?? null,
        emailVerified: identity.emailVerified === true,
        name: identity.name ?? null,
        mfaAt: identity.mfaAt instanceof Date ? identity.mfaAt : null,
        sessionRef:
          identity.sessionRef === null || identity.sessionRef === undefined
            ? null
            : yield* seal(refPurpose, identity.sessionRef),
      }
      return proven
    })

  const clearStep = serializeCookie(url, stepCookieName(url), "", 0)

  const stepOf = (step: AuthStep): Effect.Effect<SignInStep, AuthUnavailable> =>
    Effect.gen(function* () {
      switch (step?.kind) {
        case "proven":
          return {
            _tag: "Proven",
            identity: yield* identityOf(step.identity),
            setCookies: [clearStep],
          } satisfies SignInStep
        case "second_factor": {
          const sealed = yield* seal(
            stepPurpose,
            JSON.stringify({ state: step.state, until: Date.now() + STEP_SECONDS * 1000 }),
          )
          return {
            _tag: "SecondFactor",
            methods: step.methods,
            setCookies: [serializeCookie(url, stepCookieName(url), sealed, STEP_SECONDS)],
          } satisfies SignInStep
        }
        case "invalid":
          return { _tag: "Invalid" } satisfies SignInStep
        case "limited":
          return {
            _tag: "Limited",
            retryAfterSeconds: step.retryAfterSeconds,
          } satisfies SignInStep
        default:
          options.warn("Sign-in provider answered a step of no known kind")
          return yield* new AuthUnavailable({ message: UNAVAILABLE })
      }
    })

  /** The second step this browser is in, from its sealed cookie; null when none is pending. */
  const pendingStep = (request: ProviderRequest) =>
    Effect.gen(function* () {
      for (const value of cookieValues(request.headers, stepCookieName(url))) {
        const opened = yield* open(stepPurpose, value)
        if (opened === null) continue
        const pending = JSON.parse(opened) as { readonly state: string; readonly until: number }
        if (pending.until > Date.now()) return pending.state
      }
      return null
    })

  const signIn = definition.signIn
  const secondFactor = definition.secondFactor
  const redirect = definition.redirect
  const reauthenticate = definition.reauthenticate
  const endSession = definition.endSession
  const signOutUrl = definition.signOutUrl
  const revalidate = definition.revalidate
  const listSubjects = definition.listSubjects
  const checkConnection = definition.checkConnection

  return {
    id: componentId,
    label: definition.label,
    fields: definition.fields.map((field) => ({
      name: field.name,
      kind: field.kind,
      label: field.label,
      ...(field.help === undefined ? {} : { help: field.help }),
      required: field.required === true,
    })),
    configure: (settings) =>
      Effect.tryPromise({
        try: () =>
          withTimeout(
            () => definition.configure(asSettings(settings)),
            options.timeoutMs,
            "configure",
          ),
        catch: (error) => {
          options.warn("Sign-in provider configure failed", messageOf(error))
          return new ValidationError({
            message: "The sign-in provider could not check these settings",
            field: "settings",
          })
        },
      }).pipe(
        Effect.flatMap((configured) =>
          "problem" in configured
            ? Effect.fail(
                new ValidationError({
                  message: configured.problem.message,
                  field: configured.problem.field,
                }),
              )
            : Effect.succeed({
                settings: configured.settings as ProviderSettings,
                issuer: configured.issuer,
              }),
        ),
      ),
    describe: (settings) => {
      try {
        const described = definition.describe(asSettings(settings))
        return {
          methods: described.methods.map((method): SignInMethod =>
            method.kind === "redirect"
              ? { _tag: "Redirect", label: method.label }
              : {
                  _tag: "Credentials",
                  fields: [
                    { name: "email", kind: "email", autocomplete: "username" },
                    { name: "password", kind: "password", autocomplete: "current-password" },
                  ],
                  passwordReset: method.resetUrl !== undefined,
                  ...(method.resetUrl === undefined ? {} : { resetUrl: method.resetUrl }),
                },
          ),
          secondFactor: described.secondFactor,
        }
      } catch (error) {
        options.warn("Sign-in provider describe failed", messageOf(error))
        return { methods: [], secondFactor: [] }
      }
    },
    reportsMfa: definition.reportsMfa,
    ...(definition.revalidateEverySeconds === undefined
      ? {}
      : { revalidateEverySeconds: definition.revalidateEverySeconds }),
    ...(signIn === undefined
      ? {}
      : {
          signInCredentials: (input, settings, request) =>
            call("sign-in", () => signIn(input, asSettings(settings), requestOf(request))).pipe(
              Effect.flatMap(stepOf),
            ),
        }),
    ...(secondFactor === undefined
      ? {}
      : {
          secondFactor: (input, request, settings) =>
            Effect.gen(function* () {
              const state = yield* pendingStep(request)
              if (state === null) return { _tag: "Invalid" } satisfies SignInStep
              const step = yield* call("second step", () =>
                secondFactor({ ...input, state }, asSettings(settings), requestOf(request)),
              )
              return yield* stepOf(step)
            }),
        }),
    ...(redirect === undefined
      ? {}
      : {
          redirect: {
            authorizationUrl: (start) =>
              call("authorization URL", () =>
                redirect.authorizationUrl({ ...start, settings: asSettings(start.settings) }),
              ),
            callback: (input) =>
              call("callback", () =>
                redirect.callback({
                  ...input,
                  settings: asSettings(input.settings),
                  request: requestOf(input.request),
                }),
              ).pipe(
                Effect.flatMap((identity) =>
                  identity === null ? Effect.succeed(null) : identityOf(identity),
                ),
              ),
          },
        }),
    ...(reauthenticate === undefined
      ? {}
      : {
          reauthenticate: (subject, proof, context) =>
            call("reauthentication", () =>
              reauthenticate(
                { subject, email: context.email },
                proof,
                asSettings(context.settings),
              ),
            ),
        }),
    ...(endSession === undefined
      ? {}
      : {
          endSession: (sessionRef, settings) =>
            Effect.flatMap(open(refPurpose, sessionRef), (ref) =>
              ref === null
                ? Effect.void
                : call("sign-out", () =>
                    endSession(ref, settings === null ? null : asSettings(settings)),
                  ),
            ),
        }),
    ...(signOutUrl === undefined
      ? {}
      : {
          signOutUrl: (sessionRef, settings, returnTo) =>
            Effect.flatMap(open(refPurpose, sessionRef), (ref) =>
              ref === null
                ? Effect.succeed(null)
                : call("sign-out page", () => signOutUrl(ref, asSettings(settings), returnTo)),
            ),
        }),
    ...(revalidate === undefined
      ? {}
      : {
          revalidate: (sessionRef, settings) =>
            Effect.flatMap(open(refPurpose, sessionRef), (ref) =>
              ref === null
                ? Effect.succeed("revoked" as const)
                : call("revalidation", () => revalidate(ref, asSettings(settings))),
            ),
        }),
    ...(listSubjects === undefined
      ? {}
      : { listSubjects: (settings) => call("listing", () => listSubjects(asSettings(settings))) }),
    ...(checkConnection === undefined
      ? {}
      : {
          checkConnection: (settings) =>
            call("connection test", () => checkConnection(asSettings(settings))),
        }),
  }
}
