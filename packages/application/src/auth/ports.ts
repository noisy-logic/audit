import type { IdentityLink, SessionScope } from "@audit/domain/auth/schema"
import type { UserId } from "@audit/domain/ids"
import type { WorkspaceRole } from "@audit/domain/roles"
import { Context, type Effect } from "effect"
import type { UniqueViolation } from "../shared/persistence.ts"

/** The active provider, its configuration and the epoch every session is checked against. */
export interface AuthStateRecord {
  readonly provider: string
  readonly issuer: string
  readonly settings: Readonly<Record<string, unknown>>
  readonly digest: string
  readonly epoch: number
  readonly switchedAt: Date | null
}

export interface ProviderSettingsRecord {
  readonly provider: string
  readonly settings: Readonly<Record<string, unknown>>
  readonly linkByEmail: boolean
  readonly mfaByProvider: boolean
}

export interface SessionRecord {
  readonly id: string
  readonly userId: UserId
  readonly scope: SessionScope
  readonly provider: string
  readonly issuer: string
  readonly subject: string
  readonly providerSessionRef: string | null
  readonly mfaAt: Date | null
  readonly authEpoch: number
  readonly revalidateAfter: Date | null
  readonly boundIp: string
  readonly boundUa: string
  readonly ipAddress: string | null
  readonly userAgent: string | null
  readonly createdAt: Date
  readonly lastSeenAt: Date
  readonly expiresAt: Date
  readonly revokedAt: Date | null
  /** `signed_out` when the person ended it themselves. */
  readonly revokedReason: string | null
}

export type NewSession = Omit<
  SessionRecord,
  "id" | "createdAt" | "lastSeenAt" | "revokedAt" | "revokedReason"
> & {
  readonly tokenHash: string
}

/** The session a cookie names, with the member behind it and the current auth state. */
export interface SessionLookup {
  readonly session: SessionRecord
  readonly state: AuthStateRecord
  readonly member: {
    readonly role: WorkspaceRole
    readonly deactivatedAt: Date | null
  } | null
}

export type AuthTokenKind = "flow" | "proof" | "recovery" | "reauth_code" | "test"

export interface AuthTokenRecord {
  readonly id: string
  readonly kind: AuthTokenKind
  readonly userId: UserId | null
  readonly sessionId: string | null
  readonly data: Readonly<Record<string, unknown>>
  readonly authEpoch: number
  readonly createdAt: Date
  readonly expiresAt: Date
}

export interface NewAuthToken {
  readonly kind: AuthTokenKind
  readonly tokenHash: string
  readonly userId: UserId | null
  readonly sessionId: string | null
  readonly data: Readonly<Record<string, unknown>>
  readonly authEpoch: number
  readonly expiresAt: Date
}

export interface NewIdentityLink {
  readonly provider: string
  readonly issuer: string
  readonly subject: string
  readonly userId: UserId
  readonly linkedBy: IdentityLink["linkedBy"]
  readonly linkedByUser: UserId | null
  /** Omitted: confirmed now. `null`: a proposal waiting for the person or the owner. */
  readonly confirmedAt?: Date | null
  readonly confirmedBy?: IdentityLink["confirmedBy"]
}

export interface LinkRecord extends IdentityLink {
  readonly userId: UserId
}

/** A person as linking sees them: whether they may be linked to automatically, and who they are. */
export interface LinkCandidate {
  readonly userId: UserId
  readonly email: string
  readonly name: string
  readonly role: WorkspaceRole
  readonly deactivatedAt: Date | null
}

export interface AuthStoreShape {
  readonly state: () => Effect.Effect<AuthStateRecord>
  /** Must run inside `Transactions.withTransaction`; takes `FOR UPDATE`. */
  readonly lockState: () => Effect.Effect<AuthStateRecord>
  /**
   * Must run inside `Transactions.withTransaction`; takes `FOR SHARE`, so a switch waits for the
   * transaction and the transaction sees no switch half done.
   */
  readonly shareState: () => Effect.Effect<AuthStateRecord>
  /**
   * Holds the person's row `FOR SHARE` until the transaction ends. Revoking their sessions takes it
   * `FOR UPDATE`, so a sign-in and a revocation never overlap: one sees the other.
   */
  readonly lockPerson: (userId: UserId) => Effect.Effect<void>
  /** Devices `userId` trusted to skip the built-in second factor stop being trusted. */
  readonly forgetTrustedDevices: (userId: UserId) => Effect.Effect<void>
  readonly updateState: (state: Omit<AuthStateRecord, "switchedAt">) => Effect.Effect<void>
  /** Raises the epoch: every session, flow and token issued before ends. */
  readonly raiseEpoch: () => Effect.Effect<number>

  readonly providerSettings: (provider: string) => Effect.Effect<ProviderSettingsRecord>
  /** Every provider's saved draft, for `audit rotate-secret`. */
  readonly listProviderSettings: () => Effect.Effect<ReadonlyArray<ProviderSettingsRecord>>
  /** Replaces stored settings as they are (resealed), the draft's or the active one's (`null`). */
  readonly replaceSettings: (
    provider: string | null,
    settings: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<void>
  readonly saveProviderSettings: (
    record: ProviderSettingsRecord,
    updatedBy: UserId | null,
  ) => Effect.Effect<void>

  readonly findSession: (tokenHash: string) => Effect.Effect<SessionLookup | undefined>
  readonly findSessionById: (id: string) => Effect.Effect<SessionRecord | undefined>
  readonly insertSession: (session: NewSession) => Effect.Effect<SessionRecord>
  readonly touchSession: (id: string, at: Date) => Effect.Effect<void>
  readonly rebindSession: (
    id: string,
    binding: { readonly boundIp: string; readonly boundUa: string },
  ) => Effect.Effect<void>
  readonly setSessionMfa: (id: string, at: Date) => Effect.Effect<void>
  /** No live session of `userId` counts as having passed a second factor any more. */
  readonly clearUserMfa: (userId: UserId) => Effect.Effect<void>
  readonly setRevalidateAfter: (id: string, at: Date) => Effect.Effect<void>
  readonly setProviderSessionRef: (id: string, ref: string) => Effect.Effect<void>
  /** Ends one session; its provider reference, if it had one, for ending the provider's too. */
  readonly revokeSession: (
    id: string,
    at: Date,
    reason?: "signed_out",
  ) => Effect.Effect<{ readonly provider: string; readonly ref: string | null } | undefined>
  /**
   * Ends every live session of `userId` but `exceptId`, and the built-in provider's own sessions
   * of that person.
   */
  readonly revokeUserSessions: (
    userId: UserId,
    at: Date,
    exceptId?: string,
  ) => Effect.Effect<ReadonlyArray<{ readonly provider: string; readonly ref: string | null }>>
  /** Ends every live session of everyone, and the built-in provider's own sessions. */
  readonly revokeAllSessions: (at: Date) => Effect.Effect<void>
  /** Live sessions of `userId`, newest first. */
  readonly listSessions: (userId: UserId, now: Date) => Effect.Effect<ReadonlyArray<SessionRecord>>

  readonly findLinkBySubject: (
    provider: string,
    issuer: string,
    subject: string,
  ) => Effect.Effect<LinkRecord | undefined>
  readonly findLinkByUser: (
    provider: string,
    issuer: string,
    userId: UserId,
  ) => Effect.Effect<LinkRecord | undefined>
  readonly findLink: (id: string) => Effect.Effect<LinkRecord | undefined>
  readonly listLinks: (userId: UserId) => Effect.Effect<ReadonlyArray<LinkRecord>>
  /** Every link of a provider and issuer, for the dry run. */
  readonly listProviderLinks: (
    provider: string,
    issuer: string,
  ) => Effect.Effect<ReadonlyArray<LinkRecord>>
  /** Fails with `UniqueViolation` when the subject or the person is already linked there. */
  readonly insertLink: (link: NewIdentityLink) => Effect.Effect<LinkRecord, UniqueViolation>
  readonly deleteLink: (id: string) => Effect.Effect<void>
  /** Deletes a link someone removed and remembers its identity: it then links only by hand. */
  readonly removeLink: (link: LinkRecord, at: Date) => Effect.Effect<void>
  /** Whether someone removed this identity's link, so nothing may link it again by itself. */
  readonly linkRemoved: (
    provider: string,
    issuer: string,
    subject: string,
  ) => Effect.Effect<boolean>
  readonly confirmLink: (
    id: string,
    by: NonNullable<IdentityLink["confirmedBy"]>,
    at: Date,
  ) => Effect.Effect<void>
  /**
   * Removes the links of `userId` that someone other than the owner made by hand and the owner
   * never confirmed, and returns them.
   */
  readonly deleteProposedLinks: (userId: UserId) => Effect.Effect<ReadonlyArray<LinkRecord>>
  /** Ends the live sessions of `userId` that came through this sign-in. */
  readonly revokeLinkSessions: (
    userId: UserId,
    link: Pick<LinkRecord, "provider" | "issuer" | "subject">,
    at: Date,
  ) => Effect.Effect<ReadonlyArray<{ readonly provider: string; readonly ref: string | null }>>

  /** Members with this (normalized) email, active or not. */
  readonly findCandidateByEmail: (email: string) => Effect.Effect<LinkCandidate | undefined>
  readonly listCandidates: () => Effect.Effect<ReadonlyArray<LinkCandidate>>
  /** Marks the address proven now. */
  readonly markEmailProven: (userId: UserId, at: Date) => Effect.Effect<void>

  /**
   * After an automatic link, nothing from before may still sign in as the person: their built-in
   * password, passkeys and second factor, reset tokens and push subscriptions go; what features
   * let in without a session goes through their `withdrawAccess`.
   */
  readonly revokeCredentials: (userId: UserId) => Effect.Effect<void>
  /**
   * Switching to the built-in provider: every password, passkey, second factor and reset token
   * from before is unusable until the person sets a new one.
   */
  readonly clearBuiltinCredentials: () => Effect.Effect<void>
  /** Sets the built-in password of `userId` (a hash in the built-in provider's format). */
  readonly setBuiltinPassword: (userId: UserId, passwordHash: string) => Effect.Effect<void>

  readonly insertToken: (token: NewAuthToken) => Effect.Effect<void>
  /**
   * Marks the unexpired, unused token of this kind and hash used, and returns it; `undefined` when
   * there is none. Atomic, so a token works once even under concurrent requests.
   */
  readonly consumeToken: (
    kind: AuthTokenKind,
    tokenHash: string,
    now: Date,
  ) => Effect.Effect<AuthTokenRecord | undefined>
  /** The newest unused test sign-in of `userId` for `provider`. */
  readonly findTest: (
    userId: UserId,
    provider: string,
    now: Date,
  ) => Effect.Effect<(AuthTokenRecord & { readonly tokenHash: string }) | undefined>
  readonly deleteExpiredTokens: (now: Date) => Effect.Effect<void>
  /**
   * Links accounts that have a built-in password but no link at all (an older instance created
   * them) to their built-in subject. Unlinking a built-in link clears the password, so an account
   * someone unlinked is never linked again here.
   */
  readonly backfillBuiltinLinks: () => Effect.Effect<void>
  /** Deletes sessions revoked or expired before `before`. */
  readonly deleteEndedSessions: (before: Date) => Effect.Effect<void>
}

export class AuthStore extends Context.Service<AuthStore, AuthStoreShape>()(
  "@audit/application/AuthStore",
) {}
