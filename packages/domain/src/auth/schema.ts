/**
 * Signing in, as the API describes it: which provider is active and how its sign-in looks, the
 * sessions core issues, reauthentication proofs, and the owner's provider settings and switch.
 */
import { Schema } from "effect"
import { LocalizedText } from "../components/manifest.ts"
import { UserId } from "../ids.ts"
import { Password } from "../identity/schema.ts"
import { WorkspaceRole } from "../roles.ts"

/** `builtin`, or a provider component's id. */
export const ProviderId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/))
export type ProviderId = typeof ProviderId.Type

/** The provider that ships with audit and was the only one before providers existed. */
export const BUILTIN_PROVIDER = "builtin"
/** The built-in provider's issuer; its subjects are account ids. */
export const BUILTIN_ISSUER = "audit"

export const SecondFactorMethod = Schema.Literals(["totp", "backup_code"])
export type SecondFactorMethod = typeof SecondFactorMethod.Type

/** One input of a credential form. The interface labels it by `kind`. */
export const SignInField = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["email", "password", "text"]),
  autocomplete: Schema.String,
})
export type SignInField = typeof SignInField.Type

/** A way to sign in, described as data so the interface can draw it without knowing the provider. */
export const SignInMethod = Schema.Union([
  Schema.TaggedStruct("Credentials", {
    fields: Schema.Array(SignInField),
    /** Whether "forgot password" leads anywhere. */
    passwordReset: Schema.Boolean,
    /** Where people reset their password at the provider itself, when it is not done here. */
    resetUrl: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("Passkey", {}),
  /** `label` is the provider's own words, one per locale or one for all. */
  Schema.TaggedStruct("Redirect", { label: LocalizedText }),
])
export type SignInMethod = typeof SignInMethod.Type

/**
 * `ready`: sign in as described. `unavailable`: the active provider is not loaded or not
 * answering; sign-in is refused and existing sessions keep working. `recovery`: the server runs in
 * recovery mode; only a one-time link printed on the server signs the owner in.
 */
export const SignInStatus = Schema.Literals(["ready", "unavailable", "recovery"])
export type SignInStatus = typeof SignInStatus.Type

export const SignInDescription = Schema.Struct({
  provider: ProviderId,
  label: LocalizedText,
  status: SignInStatus,
  methods: Schema.Array(SignInMethod),
  /** Second steps the provider may ask for after the first. */
  secondFactor: Schema.Array(SecondFactorMethod),
})
export type SignInDescription = typeof SignInDescription.Type

export const CredentialsSignInInput = Schema.Struct({
  email: Schema.String.check(Schema.isMaxLength(320)),
  password: Schema.String.check(Schema.isMaxLength(1024)),
})
export type CredentialsSignInInput = typeof CredentialsSignInInput.Type

export const SecondFactorInput = Schema.Struct({
  method: SecondFactorMethod,
  code: Schema.String.check(Schema.isMaxLength(64)),
  /** Skip the second step on this browser for 30 days (the built-in provider's trusted device). */
  trustDevice: Schema.optionalKey(Schema.Boolean),
})
export type SecondFactorInput = typeof SecondFactorInput.Type

/** The browser's WebAuthn assertion, passed to the provider as it is. */
export const PasskeySignInInput = Schema.Struct({ response: Schema.Unknown })
export type PasskeySignInInput = typeof PasskeySignInInput.Type

export const SignInResult = Schema.Union([
  Schema.TaggedStruct("SignedIn", {
    userId: UserId,
    /** The workspace asks this person for a second factor first; only their settings open. */
    twoFactorRequired: Schema.Boolean,
  }),
  Schema.TaggedStruct("SecondFactor", { methods: Schema.Array(SecondFactorMethod) }),
])
export type SignInResult = typeof SignInResult.Type

/**
 * The answer to signing out. `location`: where the browser goes next to end the provider's own
 * session as well (such as OpenID Connect's end-session page); `null` for the app's sign-in page.
 */
export const SignedOut = Schema.Struct({ location: Schema.NullOr(Schema.String) })
export type SignedOut = typeof SignedOut.Type

/** A path inside the app (`/…`, never `//host` or a backslash), where a redirect ends. */
export const LocalPath = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.isPattern(/^\/(?![/\\])[^\\\s]*$/),
)

/** Actions that need the person to prove it is them again, each proof good for one of them. */
export const ReauthAction = Schema.Literals([
  "components.manage",
  "auth.settings",
  "roles.manage",
  "identity.link",
])
export type ReauthAction = typeof ReauthAction.Type

export const RedirectPurpose = Schema.Literals(["sign_in", "reauthenticate", "test"])
export type RedirectPurpose = typeof RedirectPurpose.Type

export const RedirectStartInput = Schema.Struct({
  purpose: RedirectPurpose,
  returnTo: Schema.optionalKey(LocalPath),
  /** For `reauthenticate`. */
  action: Schema.optionalKey(ReauthAction),
  /** For `test`: the provider being tested, which need not be active. */
  provider: Schema.optionalKey(ProviderId),
})
export type RedirectStartInput = typeof RedirectStartInput.Type

export const RedirectStarted = Schema.Struct({ url: Schema.String })
export type RedirectStarted = typeof RedirectStarted.Type

/** Whom a session the browser already held would sign in as, for the person to confirm. */
export const RedirectContinue = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  /** Where the browser goes once signed in. */
  returnTo: Schema.String,
})
export type RedirectContinue = typeof RedirectContinue.Type

export const SessionScope = Schema.Literals(["full", "recovery"])
export type SessionScope = typeof SessionScope.Type

export const SessionInfo = Schema.Struct({
  id: Schema.String,
  current: Schema.Boolean,
  provider: Schema.String,
  scope: SessionScope,
  createdAt: Schema.Date,
  lastSeenAt: Schema.Date,
  ipAddress: Schema.NullOr(Schema.String),
  userAgent: Schema.NullOr(Schema.String),
  /** Whether the sign-in included a second factor. */
  secondFactor: Schema.Boolean,
})
export type SessionInfo = typeof SessionInfo.Type

export const ReauthenticateInput = Schema.Struct({
  action: ReauthAction,
  password: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  /** A current code from the person's authenticator app. */
  code: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{6}$/))),
  /** A one-time code printed by `audit auth reauth-code`, for providers that cannot reauthenticate. */
  serverCode: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
})
export type ReauthenticateInput = typeof ReauthenticateInput.Type

export const ReauthProofIssued = Schema.Struct({ proof: Schema.String, expiresAt: Schema.Date })
export type ReauthProofIssued = typeof ReauthProofIssued.Type

/**
 * The request header carrying a proof from `POST /api/auth/reauthenticate`, single-use and bound to
 * the session and the action, on every request that needs one.
 */
export const REAUTH_PROOF_HEADER = "Reauth-Proof"

/**
 * The message of the `Forbidden` a request gets when it needs a fresh proof it did not carry (or
 * carried a spent one): the client asks the person to confirm, then sends the request again.
 */
export const PROOF_REQUIRED = "Confirm it is you first (POST /api/auth/reauthenticate)"

/** How the person reauthenticates with the active provider. */
export const ReauthMethod = Schema.Literals(["password", "code", "redirect", "server_code"])
export type ReauthMethod = typeof ReauthMethod.Type

/** The signed-in person's own security settings, as far as the active provider offers them. */
export const OwnSecurity = Schema.Struct({
  provider: Schema.String,
  /** The provider's self-service routes (password, second factor, passkeys), or null for none. */
  selfServicePath: Schema.NullOr(Schema.String),
  changePassword: Schema.Boolean,
  secondFactor: Schema.Boolean,
  passkeys: Schema.Boolean,
  reauthentication: Schema.Array(ReauthMethod),
  /** Whether this session's sign-in included a second factor. */
  sessionSecondFactor: Schema.Boolean,
})
export type OwnSecurity = typeof OwnSecurity.Type

export const PasswordResetRequestInput = Schema.Struct({
  email: Schema.String.check(Schema.isMaxLength(320)),
})
export type PasswordResetRequestInput = typeof PasswordResetRequestInput.Type

export const PasswordResetInput = Schema.Struct({
  token: Schema.String.check(Schema.isMaxLength(256)),
  password: Password,
})
export type PasswordResetInput = typeof PasswordResetInput.Type

// --- Owner: providers and switching ------------------------------------------------

/**
 * One setting of a provider, drawn by the host. `secret` values are stored sealed and never sent
 * back (`ProviderInfo.secretsSet` says which are set); `list` is a list of lines.
 */
export const ProviderSettingField = Schema.Struct({
  name: Schema.String,
  kind: Schema.Literals(["text", "url", "boolean", "secret", "list", "number"]),
  label: LocalizedText,
  /** What to enter and where to find it. */
  help: Schema.optionalKey(LocalizedText),
  required: Schema.Boolean,
})
export type ProviderSettingField = typeof ProviderSettingField.Type

/**
 * One step of a provider's connection test, for the owner: what was tried, whether it worked, and
 * in the provider's words what to change when it did not.
 */
export const ConnectionCheck = Schema.Struct({
  name: LocalizedText,
  ok: Schema.Boolean,
  message: LocalizedText,
})
export type ConnectionCheck = typeof ConnectionCheck.Type

export const ConnectionReport = Schema.Struct({
  provider: ProviderId,
  ok: Schema.Boolean,
  checks: Schema.Array(ConnectionCheck),
})
export type ConnectionReport = typeof ConnectionReport.Type

export const ProviderCapability = Schema.Literals([
  "credentials",
  "passkey",
  "second_factor",
  "redirect",
  "reauthenticate",
  "password_reset",
  "self_service",
  "revoke",
  "create_subject",
  "disable_subject",
  "list_subjects",
  "revalidate",
  "reports_mfa",
  "connection_test",
])
export type ProviderCapability = typeof ProviderCapability.Type

export const ProviderInfo = Schema.Struct({
  id: ProviderId,
  label: LocalizedText,
  active: Schema.Boolean,
  capabilities: Schema.Array(ProviderCapability),
  fields: Schema.Array(ProviderSettingField),
  /** The saved draft, without its secrets; it signs people in only once a switch made it active. */
  settings: Schema.Record(Schema.String, Schema.Unknown),
  /** The `secret` fields that have a value; a save that leaves one out keeps it. */
  secretsSet: Schema.Array(Schema.String),
  /** The issuer and digest of the draft, or null when it is not valid. */
  issuer: Schema.NullOr(Schema.String),
  digest: Schema.NullOr(Schema.String),
  /**
   * For a redirect provider with a valid draft: the redirect address to register at its issuer.
   * Each issuer has its own; it changes with the issuer.
   */
  redirectUri: Schema.NullOr(Schema.String),
  linkByEmail: Schema.Boolean,
  mfaByProvider: Schema.Boolean,
})
export type ProviderInfo = typeof ProviderInfo.Type

export const AuthOverview = Schema.Struct({
  provider: ProviderId,
  issuer: Schema.String,
  digest: Schema.String,
  epoch: Schema.Finite,
  switchedAt: Schema.NullOr(Schema.Date),
  recoveryMode: Schema.Boolean,
  providers: Schema.Array(ProviderInfo),
})
export type AuthOverview = typeof AuthOverview.Type

export const UpdateProviderSettingsInput = Schema.Struct({
  settings: Schema.Record(Schema.String, Schema.Unknown),
  linkByEmail: Schema.optionalKey(Schema.Boolean),
  mfaByProvider: Schema.optionalKey(Schema.Boolean),
})
export type UpdateProviderSettingsInput = typeof UpdateProviderSettingsInput.Type

export const ProviderSettingsSaved = Schema.Struct({
  issuer: Schema.String,
  digest: Schema.String,
  /** The configuration differs from the active one: it applies only through a switch. */
  switchNeeded: Schema.Boolean,
})
export type ProviderSettingsSaved = typeof ProviderSettingsSaved.Type

export const TestSignInInput = Schema.Union([
  Schema.TaggedStruct("Credentials", {
    email: Schema.String.check(Schema.isMaxLength(320)),
    password: Schema.String.check(Schema.isMaxLength(1024)),
  }),
  /**
   * For a provider whose old credentials a switch makes unusable (the built-in one): the owner's
   * new password, which the switch sets.
   */
  Schema.TaggedStruct("NewPassword", { password: Password }),
])
export type TestSignInInput = typeof TestSignInInput.Type

export const TestSignInResult = Schema.Struct({
  digest: Schema.String,
  subject: Schema.String,
  testedAt: Schema.Date,
})
export type TestSignInResult = typeof TestSignInResult.Type

export const DryRunOutcome = Schema.Literals([
  "linked",
  "links_by_email",
  "joins_by_invite",
  "needs_admin",
  "no_account",
  "cannot_tell",
  "deactivated",
])
export type DryRunOutcome = typeof DryRunOutcome.Type

export const DryRunPerson = Schema.Struct({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
  role: WorkspaceRole,
  outcome: DryRunOutcome,
  reason: Schema.NullOr(Schema.String),
})
export type DryRunPerson = typeof DryRunPerson.Type

export const DryRunReport = Schema.Struct({
  provider: ProviderId,
  issuer: Schema.String,
  digest: Schema.String,
  /** False: the provider cannot list its people, so who can sign in afterwards cannot be told. */
  canListSubjects: Schema.Boolean,
  testedAt: Schema.NullOr(Schema.Date),
  people: Schema.Array(DryRunPerson),
  /** Why the workspace's second-factor policy would refuse the switch, or null. */
  blocker: Schema.NullOr(Schema.String),
})
export type DryRunReport = typeof DryRunReport.Type

export const ActivateProviderInput = Schema.Struct({ digest: Schema.String })
export type ActivateProviderInput = typeof ActivateProviderInput.Type

// --- Identity links ------------------------------------------------------------------

export const IdentityLinkSource = Schema.Literals([
  "setup",
  "invite",
  "migration",
  "verified_email",
  "admin",
  "switch",
  "cli",
  "reset",
])

export const IdentityLinkConfirmer = Schema.Literals(["person", "owner"])

export const IdentityLink = Schema.Struct({
  id: Schema.String,
  provider: Schema.String,
  issuer: Schema.String,
  subject: Schema.String,
  linkedBy: IdentityLinkSource,
  /**
   * Null: a link made by hand by someone other than the owner, which signs nobody in until the
   * person confirms it from their own session or the owner confirms it with a proof.
   */
  confirmedAt: Schema.NullOr(Schema.Date),
  /** Null for links nobody made by hand (setup, invites, the verified address, a switch). */
  confirmedBy: Schema.NullOr(IdentityLinkConfirmer),
  createdAt: Schema.Date,
})
export type IdentityLink = typeof IdentityLink.Type

export const LinkIdentityInput = Schema.Struct({
  provider: ProviderId,
  issuer: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  subject: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
})
export type LinkIdentityInput = typeof LinkIdentityInput.Type
