/**
 * Signing in, as the interface needs it. The sign-in page draws what `GET /api/auth/provider`
 * describes; a provider that is down or not loaded answers 503 (`AuthUnavailable`), never 401, so
 * a client keeps a session that is still good. Requests that need a fresh proof that it is the
 * person (component changes, auth settings, role management, linking a privileged account) carry
 * it in the `Reauth-Proof` header, from `POST /api/auth/reauthenticate`.
 *
 * A redirect provider whose identity comes from a session the browser already held sends the
 * browser to `/sign-in?continue=1`: `GET /api/auth/redirect/continue` says whom it continues as,
 * `POST` signs in after the person's yes, `DELETE` forgets it.
 *
 * Three routes are not part of this contract, being browser navigations or the provider's own:
 * `GET /api/auth/redirect/callback/<tag>` (a redirect provider sends the browser back here, to a
 * path of its own per provider and issuer: `ProviderInfo.redirectUri`),
 * `GET /api/auth/recover/<token>` (the owner's recovery link from `audit auth recover`), and
 * `/api/auth/builtin/*` (the built-in provider's pages for the person: password, second factor,
 * passkeys; `OwnSecurity.selfServicePath`).
 */
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api"
import {
  AuthOverview,
  ConnectionReport,
  CredentialsSignInInput,
  DryRunReport,
  IdentityLink,
  LinkIdentityInput,
  OwnSecurity,
  PasskeySignInInput,
  PasswordResetInput,
  PasswordResetRequestInput,
  ProviderId,
  ProviderSettingsSaved,
  ReauthenticateInput,
  ReauthProofIssued,
  RedirectContinue,
  RedirectStarted,
  RedirectStartInput,
  SecondFactorInput,
  SessionInfo,
  SignInDescription,
  SignInResult,
  SignedOut,
  TestSignInInput,
  TestSignInResult,
  UpdateProviderSettingsInput,
  ActivateProviderInput,
} from "@audit/domain/auth/schema"
import { UserId, Uuid } from "@audit/domain/ids"
import {
  AuthUnavailable,
  CommandErrors,
  Forbidden,
  NotFound,
  RateLimited,
  Unauthorized,
  ValidationError,
} from "../errors.ts"
import { Authentication } from "../http.ts"

const SignInErrors = [Unauthorized, RateLimited, AuthUnavailable, ValidationError] as const

/** Before a session exists, and on the way out. */
export const AuthApi = HttpApiGroup.make("auth")
  .add(HttpApiEndpoint.get("provider", "/api/auth/provider", { success: SignInDescription }))
  .add(
    HttpApiEndpoint.post("signIn", "/api/auth/sign-in/email", {
      payload: CredentialsSignInInput,
      success: SignInResult,
      error: SignInErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("secondFactor", "/api/auth/sign-in/second-factor", {
      payload: SecondFactorInput,
      success: SignInResult,
      error: SignInErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("passkeyOptions", "/api/auth/sign-in/passkey/options", {
      success: Schema.Unknown,
      error: [AuthUnavailable, ValidationError],
    }),
  )
  .add(
    HttpApiEndpoint.post("passkey", "/api/auth/sign-in/passkey", {
      payload: PasskeySignInInput,
      success: SignInResult,
      error: SignInErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("redirectStart", "/api/auth/redirect/start", {
      payload: RedirectStartInput,
      success: RedirectStarted,
      error: [Forbidden, AuthUnavailable, ValidationError, Unauthorized, RateLimited],
    }),
  )
  .add(
    HttpApiEndpoint.get("redirectContinueShow", "/api/auth/redirect/continue", {
      success: RedirectContinue,
      error: [Unauthorized],
    }),
  )
  .add(
    HttpApiEndpoint.post("redirectContinue", "/api/auth/redirect/continue", {
      success: SignInResult,
      error: SignInErrors,
    }),
  )
  .add(HttpApiEndpoint.delete("redirectContinueDecline", "/api/auth/redirect/continue"))
  .add(
    HttpApiEndpoint.post("signOut", "/api/auth/sign-out", {
      success: SignedOut,
      error: [AuthUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.post("requestPasswordReset", "/api/auth/password-reset/request", {
      payload: PasswordResetRequestInput,
      error: [RateLimited, AuthUnavailable, ValidationError],
    }),
  )
  .add(
    HttpApiEndpoint.post("resetPassword", "/api/auth/password-reset", {
      payload: PasswordResetInput,
      error: [AuthUnavailable, ValidationError],
    }),
  )

/** The signed-in person's sessions, own security settings and reauthentication. */
export const AuthSessionApi = HttpApiGroup.make("authSession")
  .add(
    HttpApiEndpoint.get("sessions", "/api/auth/sessions", {
      success: Schema.Array(SessionInfo),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.delete("revokeSession", "/api/auth/sessions/:sessionId", {
      params: { sessionId: Uuid },
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("revokeOtherSessions", "/api/auth/sessions/revoke-others", {
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("security", "/api/auth/security", {
      success: OwnSecurity,
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.get("identities", "/api/auth/identities", {
      success: Schema.Array(IdentityLink),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("confirmIdentity", "/api/auth/identities/:linkId/confirm", {
      params: { linkId: Uuid },
      error: [...CommandErrors, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.delete("removeIdentity", "/api/auth/identities/:linkId", {
      params: { linkId: Uuid },
      error: [...CommandErrors, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.post("reauthenticate", "/api/auth/reauthenticate", {
      payload: ReauthenticateInput,
      success: ReauthProofIssued,
      error: [...CommandErrors, AuthUnavailable],
    }),
  )
  .middleware(Authentication)

const providerParams = { params: { providerId: ProviderId } }

/**
 * The owner's sign-in settings: providers, their settings, the connection test, the test sign-in,
 * the dry run and the switch. Owner only, also from a recovery session; saving and switching need
 * a `Reauth-Proof` for `auth.settings`. Secret settings are never sent back (`secretsSet`).
 */
export const AuthAdminApi = HttpApiGroup.make("authAdmin")
  .add(
    HttpApiEndpoint.get("overview", "/api/auth/providers", {
      success: AuthOverview,
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.put("saveSettings", "/api/auth/providers/:providerId/settings", {
      ...providerParams,
      payload: UpdateProviderSettingsInput,
      success: ProviderSettingsSaved,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("test", "/api/auth/providers/:providerId/test", {
      ...providerParams,
      payload: TestSignInInput,
      success: TestSignInResult,
      error: [...CommandErrors, AuthUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.post("check", "/api/auth/providers/:providerId/check", {
      ...providerParams,
      success: ConnectionReport,
      error: [...CommandErrors, AuthUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.post("dryRun", "/api/auth/providers/:providerId/dry-run", {
      ...providerParams,
      success: DryRunReport,
      error: [...CommandErrors, AuthUnavailable],
    }),
  )
  .add(
    HttpApiEndpoint.post("linkOwner", "/api/auth/providers/:providerId/link-owner", {
      ...providerParams,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("activate", "/api/auth/providers/:providerId/activate", {
      ...providerParams,
      payload: ActivateProviderInput,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

const userParams = { params: { userId: UserId } }

/**
 * The sign-ins linked to a person. Linking and unlinking by hand need `members.manage`, every
 * permission the person holds, the owner for an admin, and a `Reauth-Proof` for `identity.link`
 * when the person holds more than the member defaults.
 */
export const IdentityLinksApi = HttpApiGroup.make("identityLinks")
  .add(
    HttpApiEndpoint.get("list", "/api/members/:userId/identities", {
      ...userParams,
      success: Schema.Array(IdentityLink),
      error: [Forbidden],
    }),
  )
  .add(
    HttpApiEndpoint.post("link", "/api/members/:userId/identities", {
      ...userParams,
      payload: LinkIdentityInput,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.delete("unlink", "/api/members/:userId/identities/:linkId", {
      params: { userId: UserId, linkId: Uuid },
      error: [...CommandErrors, NotFound],
    }),
  )
  .add(
    HttpApiEndpoint.post("confirm", "/api/members/:userId/identities/:linkId/confirm", {
      params: { userId: UserId, linkId: Uuid },
      error: [...CommandErrors, NotFound],
    }),
  )
  .middleware(Authentication)
