/**
 * Account creation shared by first-run setup, invite acceptance, the CLI and sign-in through a
 * provider with an invited address. Writes the user, its entity, profile and membership directly,
 * so the account, its membership and its grants commit together, and links it to the identity it
 * signs in with: a password is a built-in credential (subject: the account id), otherwise the
 * provider's identity is linked and no local credential exists.
 */
import { BUILTIN_ISSUER, BUILTIN_PROVIDER, type IdentityLink } from "@audit/domain/auth/schema"
import { Conflict, ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import type { Locale } from "@audit/domain/identity/schema"
import type { WorkspaceRole } from "@audit/domain/roles"
import { Effect } from "effect"
import { AuthStore } from "../auth/ports.ts"
import { Authz } from "../authz.ts"
import { emit, record } from "../trail.ts"
import { newId } from "../shared/ids.ts"
import { IdentityStore, PasswordHasher } from "./ports.ts"

export type NewAccount = {
  readonly name: string
  readonly email: string
  readonly role: WorkspaceRole
  readonly invitedBy: UserId | null
  readonly locale?: Locale
  readonly timezone?: string
  readonly linkedBy: IdentityLink["linkedBy"]
} & (
  | { readonly password: string }
  | { readonly passwordHash: string }
  | {
      readonly identity: {
        readonly provider: string
        readonly issuer: string
        readonly subject: string
      }
    }
  /** No way to sign in yet: someone links one by hand (the owner, from a recovery session). */
  | { readonly unlinked: true }
)

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

/**
 * Refuses a time zone the runtime does not know; quiet hours and reminders format dates in it.
 * Any name it formats in is taken as given: browsers report some zones by their older name
 * (`Asia/Calcutta`), which `Intl.supportedValuesOf` leaves out.
 */
export const checkTimezone = (timezone: string | undefined) =>
  timezone === undefined
    ? Effect.void
    : Effect.try({
        try: () => Intl.DateTimeFormat("en", { timeZone: timezone }),
        catch: () => new ValidationError({ message: "Unknown time zone", field: "timezone" }),
      }).pipe(Effect.asVoid)

export const createAccount = (input: NewAccount) =>
  Effect.gen(function* () {
    yield* checkTimezone(input.timezone)
    const store = yield* IdentityStore
    const email = normalizeEmail(input.email)
    const userId = yield* newId<UserId>()
    const passwordHash =
      "identity" in input || "unlinked" in input
        ? null
        : "passwordHash" in input
          ? input.passwordHash
          : yield* (yield* PasswordHasher).hash(input.password)

    yield* store
      .insertAccount({
        userId,
        name: input.name,
        email,
        passwordHash,
        timezone: input.timezone ?? "UTC",
        locale: input.locale ?? null,
        role: input.role,
        invitedBy: input.invitedBy,
      })
      .pipe(
        Effect.catchTag("UniqueViolation", () =>
          Effect.fail(new Conflict({ message: "An account with this email already exists" })),
        ),
      )
    if (!("unlinked" in input)) {
      const identity =
        "identity" in input
          ? input.identity
          : { provider: BUILTIN_PROVIDER, issuer: BUILTIN_ISSUER, subject: userId }
      yield* (yield* AuthStore)
        .insertLink({
          ...identity,
          userId,
          linkedBy: input.linkedBy,
          linkedByUser: input.invitedBy,
        })
        .pipe(
          Effect.catchTag("UniqueViolation", () =>
            Effect.fail(new Conflict({ message: "This sign-in is already linked to an account" })),
          ),
        )
    }
    // Role-based grants (workspace space, workspace-visible projects) apply from the first request.
    const authz = yield* Authz
    yield* authz.rebuild({ userId })

    yield* record({
      action: "member.joined",
      entityId: userId,
      entityType: "user",
      details: { email, role: input.role },
    })
    yield* emit({
      _tag: "MembersChanged",
      userId,
      entityId: userId,
      projectId: null,
      actorId: input.invitedBy,
      version: null,
    })
    return userId
  })
