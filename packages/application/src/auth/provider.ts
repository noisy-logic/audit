/**
 * The contract a sign-in provider fills. A provider proves who someone is and says so as an
 * identity (`issuer`, `subject`, what it knows of the email, whether a second factor was used);
 * it never names a user. Core owns everything after that: linking the identity to a person,
 * sessions and their cookie, lockout and rate limits, uniform errors and the audit trail.
 *
 * Exactly one provider is active (`auth_state`). Each one registers once, before the server
 * listens, through `AuthProviders.register`; the built-in provider does so at start, provider
 * components (`phase: "boot"`) through `host.auth.provider`, under their component id.
 *
 * Settings reach a provider as the owner saved them, its `secret` fields opened; core stores those
 * sealed and never shows them again.
 *
 * Every method that talks to the provider fails with `AuthUnavailable` when the provider cannot
 * answer, never with a refusal: a refusal is a value (`Invalid`, `wrong`, `revoked`).
 */
import type {
  ConnectionCheck,
  ProviderCapability,
  ProviderSettingField,
  SecondFactorMethod,
  SignInMethod,
} from "@audit/domain/auth/schema"
import type { LocalizedText } from "@audit/domain/components/manifest"
import { type AuthUnavailable, ValidationError } from "@audit/domain/errors"
import { Context, Effect, Layer } from "effect"
import { createHash } from "node:crypto"

/** What a provider proved. `subject` is the provider's stable id for the person, never the email. */
export interface ProvenIdentity {
  readonly issuer: string
  readonly subject: string
  readonly email: string | null
  /** The provider vouches that the person controls `email`. */
  readonly emailVerified: boolean
  readonly name: string | null
  /** When this sign-in passed a second factor, as the provider reports it; null for none. */
  readonly mfaAt: Date | null
  /** The provider's own session behind this sign-in, for ending it and asking about it later. */
  readonly sessionRef: string | null
}

/** The request a provider acts for: its headers (client address and cookies included). */
export interface ProviderRequest {
  readonly headers: Headers
}

/** A provider's own cookies for the browser (only a provider running in this process sets any). */
export type SetCookies = ReadonlyArray<string>

export type SignInStep =
  | {
      readonly _tag: "Proven"
      readonly identity: ProvenIdentity
      readonly setCookies: SetCookies
    }
  | {
      readonly _tag: "SecondFactor"
      readonly methods: ReadonlyArray<SecondFactorMethod>
      /**
       * What the provider needs back for the second step. Core keeps it sealed in its own step
       * cookie, bound to the account whose password was right, and hands it to `secondFactor`.
       */
      readonly state: string
      /** Whose password it was, when the provider can tell before the step: core checks it first. */
      readonly subject: string | null
    }
  /** Wrong credentials, unknown person, expired challenge: always the same answer. */
  | { readonly _tag: "Invalid" }
  /** The provider's own limit refused the attempt: nothing was checked, so no failure counts. */
  | { readonly _tag: "Limited"; readonly retryAfterSeconds: number }

export type ProviderSettings = Readonly<Record<string, unknown>>

/** Below it, each provider and issuer has its own path (`redirectCallbackPath`). */
export const REDIRECT_CALLBACK_PATH = "/api/auth/redirect/callback"

/**
 * Where a redirect comes back for `provider` at `issuer`, the redirect address to register there:
 * a path of its own for each, so a code one issuer sends back is never handed to another.
 */
export const redirectCallbackPath = (provider: string, issuer: string) =>
  `${REDIRECT_CALLBACK_PATH}/${createHash("sha256")
    .update(`${provider}\n${issuer}`)
    .digest("base64url")
    .slice(0, 22)}`

export interface RedirectStart {
  readonly settings: ProviderSettings
  readonly redirectUri: string
  readonly state: string
  readonly nonce: string
  /** PKCE S256 challenge of the verifier core keeps. */
  readonly codeChallenge: string
  /** Ask the person to sign in again even with a live provider session (reauthentication). */
  readonly forceLogin: boolean
}

export interface RedirectCallback {
  readonly settings: ProviderSettings
  readonly redirectUri: string
  /** The callback's query, `state` already checked by core. */
  readonly query: URLSearchParams
  readonly nonce: string
  readonly codeVerifier: string
  /** For reauthentication: the sign-in must be newer than this. */
  readonly authenticatedAfter: Date | null
  /** The callback request itself (a provider reading a session its own site set, say). */
  readonly request: ProviderRequest
}

export interface RedirectSignIn {
  /**
   * The identity comes from a session the browser already held, not a sign-in it just made at the
   * provider: someone else may have set it. The person sees whom it continues as and confirms.
   */
  readonly confirmSignIn: boolean
  readonly authorizationUrl: (start: RedirectStart) => Effect.Effect<string, AuthUnavailable>
  readonly callback: (
    callback: RedirectCallback,
  ) => Effect.Effect<ProvenIdentity | null, AuthUnavailable>
}

/** What a self-service route call changed, for core to apply to its own session. */
export interface SelfServiceOutcome {
  readonly response: Response
  /** The person just passed a second factor (enrolment), so the session counts as having one. */
  readonly secondFactorPassed?: boolean
  /** The password changed; other sessions end when `endOtherSessions`. */
  readonly passwordChanged?: { readonly endOtherSessions: boolean }
  /** The provider replaced its session behind core's (enrolment, a changed password): the new one. */
  readonly sessionRef?: string
  /** The page refused the person's password: core counts it as a refused confirmation. */
  readonly passwordRefused?: boolean
  /** The person turned their second factor off: no session of theirs counts as having one. */
  readonly secondFactorRemoved?: boolean
}

export interface Subject {
  readonly subject: string
  readonly email: string | null
  readonly emailVerified: boolean
}

/**
 * `needs_password`: the subject has a password, and only it confirms (a code would trade it for a
 * six-digit search). `needs_code`: the password alone does not say whose it is (the provider would
 * ask a second step); the code with it does. `unavailable`: the subject has no such factor.
 */
export type ReauthCheck = "ok" | "wrong" | "needs_password" | "needs_code" | "unavailable"

export interface AuthProvider {
  readonly id: string
  readonly label: LocalizedText
  /** The settings the owner fills in, drawn by the host. */
  readonly fields: ReadonlyArray<ProviderSettingField>
  /** Checks and normalises settings; the issuer they name is part of every link. */
  readonly configure: (settings: ProviderSettings) => Effect.Effect<
    {
      readonly settings: ProviderSettings
      readonly issuer: string
    },
    ValidationError
  >
  /** How sign-in looks under `settings`. */
  readonly describe: (settings: ProviderSettings) => {
    readonly methods: ReadonlyArray<SignInMethod>
    readonly secondFactor: ReadonlyArray<SecondFactorMethod>
  }
  /** The provider reports, per sign-in, whether a second factor was used (`mfaAt`). */
  readonly reportsMfa: boolean
  /**
   * For providers whose own sessions can end without core hearing of it: core asks again this
   * often (`revalidate`), and refuses a session it could not confirm for this long.
   */
  readonly revalidateEverySeconds?: number

  readonly signInCredentials?: (
    input: { readonly email: string; readonly password: string },
    settings: ProviderSettings,
    request: ProviderRequest,
  ) => Effect.Effect<SignInStep, AuthUnavailable>
  readonly passkeyOptions?: (
    request: ProviderRequest,
  ) => Effect.Effect<
    { readonly options: unknown; readonly setCookies: SetCookies },
    AuthUnavailable
  >
  readonly signInPasskey?: (
    response: unknown,
    request: ProviderRequest,
  ) => Effect.Effect<SignInStep, AuthUnavailable>
  readonly secondFactor?: (
    input: {
      readonly method: SecondFactorMethod
      readonly code: string
      readonly trustDevice: boolean
      /** The `state` of the `SecondFactor` step this browser is in. */
      readonly state: string
    },
    request: ProviderRequest,
    settings: ProviderSettings,
  ) => Effect.Effect<SignInStep, AuthUnavailable>
  readonly redirect?: RedirectSignIn

  /**
   * Checks a password or an authenticator code of `subject` again, before a sensitive action.
   * `email` is the person's address here, for providers that sign in by address.
   */
  readonly reauthenticate?: (
    subject: string,
    proof: { readonly password?: string; readonly code?: string },
    context: { readonly email: string; readonly settings: ProviderSettings },
  ) => Effect.Effect<ReauthCheck, AuthUnavailable>
  /** Starts a password reset; answers the same whether or not the address has an account. */
  readonly requestPasswordReset?: (
    email: string,
    request: ProviderRequest,
    settings: ProviderSettings,
  ) => Effect.Effect<void, AuthUnavailable>
  /** Sets a new password from a reset token; the subject it reset, or null for a bad token. */
  readonly resetPassword?: (
    token: string,
    password: string,
    request: ProviderRequest,
    settings: ProviderSettings,
  ) => Effect.Effect<string | null, AuthUnavailable>
  /** Sets `subject`'s password outright (the built-in provider, when the owner switches to it). */
  readonly setPassword?: (subject: string, password: string) => Effect.Effect<void>
  /** The person's own security pages (password, second factor, passkeys) at `path`. */
  readonly selfService?: {
    readonly path: string
    readonly changePassword: boolean
    readonly secondFactor: boolean
    readonly passkeys: boolean
    readonly handle: (
      request: Request,
      session: {
        readonly subject: string
        readonly sessionRef: string | null
        /** Whether this session's sign-in passed a second factor. */
        readonly secondFactorPassed: boolean
      },
    ) => Effect.Effect<SelfServiceOutcome, AuthUnavailable>
  }
  /**
   * Ends the provider's own session behind a core session. Best effort. `settings` are those it
   * runs under now, or null when it is no longer the active provider; the reference must carry
   * whatever else is needed, as the configuration may have changed since the session began.
   */
  readonly endSession?: (
    sessionRef: string,
    settings: ProviderSettings | null,
  ) => Effect.Effect<void, AuthUnavailable>
  /**
   * Where the browser goes after its own sign-out, to end the provider's session there too; null
   * for nowhere. `returnTo` is the app's page the provider may send it back to.
   */
  readonly signOutUrl?: (
    sessionRef: string,
    settings: ProviderSettings,
    returnTo: string,
  ) => Effect.Effect<string | null, AuthUnavailable>
  /**
   * Whether a session the provider just made still exists: a password reset or a revocation that
   * committed meanwhile ends it, and then the sign-in must not become a core session either.
   */
  readonly sessionExists?: (sessionRef: string) => Effect.Effect<boolean, AuthUnavailable>
  /** Whether the provider's session behind a core session still holds. */
  readonly revalidate?: (
    sessionRef: string,
    settings: ProviderSettings,
  ) => Effect.Effect<"valid" | "revoked", AuthUnavailable>
  readonly createSubject?: (
    input: { readonly email: string; readonly name: string },
    settings: ProviderSettings,
  ) => Effect.Effect<{ readonly subject: string }, AuthUnavailable>
  readonly setDisabled?: (
    subject: string,
    disabled: boolean,
    settings: ProviderSettings,
  ) => Effect.Effect<void, AuthUnavailable>
  /** Everyone the provider knows, for the dry run of a switch. */
  readonly listSubjects?: (
    settings: ProviderSettings,
  ) => Effect.Effect<ReadonlyArray<Subject>, AuthUnavailable>
  /**
   * The owner's connection test of `settings`: each step tried and, where one failed, what to
   * change. Only the owner reads it, so it may name addresses and answers; never a secret.
   */
  readonly checkConnection?: (
    settings: ProviderSettings,
  ) => Effect.Effect<ReadonlyArray<ConnectionCheck>, AuthUnavailable>
}

/** What the provider can do, as the owner's settings page lists it. */
export const capabilities = (provider: AuthProvider): ReadonlyArray<ProviderCapability> => {
  const has: Array<[ProviderCapability, boolean]> = [
    ["credentials", provider.signInCredentials !== undefined],
    ["passkey", provider.signInPasskey !== undefined],
    ["second_factor", provider.secondFactor !== undefined],
    ["redirect", provider.redirect !== undefined],
    ["reauthenticate", provider.reauthenticate !== undefined || provider.redirect !== undefined],
    ["password_reset", provider.resetPassword !== undefined],
    ["self_service", provider.selfService !== undefined],
    ["revoke", provider.endSession !== undefined],
    ["create_subject", provider.createSubject !== undefined],
    ["disable_subject", provider.setDisabled !== undefined],
    ["list_subjects", provider.listSubjects !== undefined],
    ["revalidate", provider.revalidate !== undefined],
    ["reports_mfa", provider.reportsMfa],
    ["connection_test", provider.checkConnection !== undefined],
  ]
  return has.filter(([, present]) => present).map(([capability]) => capability)
}

export interface AuthProvidersShape {
  /** Adds a provider. Fails when its id is taken: a provider can never replace another. */
  readonly register: (provider: AuthProvider) => Effect.Effect<void, ValidationError>
  /** Removes a provider component's provider when it stops (never the active one's: see commands). */
  readonly unregister: (id: string) => Effect.Effect<void>
  readonly get: (id: string) => AuthProvider | undefined
  readonly list: () => ReadonlyArray<AuthProvider>
  /**
   * `AUTH_PROVIDER=builtin`: the configured provider is not used; only the owner signs in, through a
   * one-time link printed by `audit auth recover`, into a session limited to the auth settings.
   */
  readonly recoveryMode: boolean
}

/** The loaded providers. The active one is chosen in the database, not here. */
export class AuthProviders extends Context.Service<AuthProviders, AuthProvidersShape>()(
  "@audit/application/AuthProviders",
) {
  static readonly layer = (options: { readonly recoveryMode: boolean }) =>
    Layer.sync(AuthProviders, () => {
      const providers = new Map<string, AuthProvider>()
      return AuthProviders.of({
        recoveryMode: options.recoveryMode,
        register: (provider) =>
          providers.has(provider.id)
            ? Effect.fail(
                new ValidationError({
                  message: `A sign-in provider "${provider.id}" is already registered`,
                  field: "provider",
                }),
              )
            : Effect.sync(() => {
                providers.set(provider.id, provider)
              }),
        unregister: (id) =>
          Effect.sync(() => {
            providers.delete(id)
          }),
        get: (id) => providers.get(id),
        list: () => [...providers.values()],
      })
    })
}
