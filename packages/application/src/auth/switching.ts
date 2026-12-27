/**
 * The owner's sign-in settings and the switch between providers.
 *
 * A provider's settings are owner-only, and every change needs a fresh proof (`auth.settings`).
 * Saving makes a draft; it signs people in only once a switch made it active, and a draft whose
 * issuer or base URL differs from the active one is a switch too. A switch needs, all in one
 * transaction: the owner's test sign-in with exactly that configuration, under 15 minutes old,
 * from the same session; a proof; a workspace second-factor policy the provider can meet. It then
 * activates the configuration, raises the auth epoch and ends every session, so every instance and
 * every open socket follows at once. Switching to the built-in provider leaves the old passwords,
 * passkeys and second factors unusable: everyone sets a new password, the owner's being the one
 * they chose for the test.
 */
import { CurrentActor } from "@audit/domain/actor"
import {
  type AuthOverview,
  BUILTIN_ISSUER,
  type ConnectionReport,
  BUILTIN_PROVIDER,
  type DryRunPerson,
  type DryRunReport,
  type ProviderInfo,
  type ProviderSettingsSaved,
  type TestSignInInput,
  type TestSignInResult,
  type UpdateProviderSettingsInput,
} from "@audit/domain/auth/schema"
import { Conflict, Forbidden, NotFound, RateLimited, ValidationError } from "@audit/domain/errors"
import { defaultWorkspaceSettings } from "@audit/domain/identity/schema"
import type { UserId } from "@audit/domain/ids"
import { Effect, Schema } from "effect"
import { assertPasswordAllowed } from "../admin/passwords.ts"
import * as Command from "../command.ts"
import { normalizeEmail } from "../identity/accounts.ts"
import { IdentityReads, PasswordHasher } from "../identity/ports.ts"
import { CurrentSession } from "../identity/sessions.ts"
import { AppConfig } from "../shared/config.ts"
import { generateToken, sha256Hex } from "../shared/tokens.ts"
import { emit, record } from "../trail.ts"
import { emailLinkProblem } from "./linking.ts"
import { AuthStore } from "./ports.ts"
import {
  type AuthProvider,
  AuthProviders,
  capabilities,
  type ProvenIdentity,
  type ProviderRequest,
  type ProviderSettings,
  redirectCallbackPath,
} from "./provider.ts"
import { consumeProof, countRefusedPassword, passwordGuessesLeft } from "./reauth.ts"
import {
  openSettings,
  sealSettings,
  visibleSettings,
  withKeptSecrets,
} from "./provider-settings.ts"
import { configDigest } from "./state.ts"

/** How long a test sign-in stands for a switch. */
const TEST_MS = 15 * 60_000

/** The owner, acting from a session. Recovery sessions are the owner's too. */
export const requireOwner = (action: string) =>
  Effect.gen(function* () {
    const actor = yield* CurrentActor
    if (actor._tag !== "user" || actor.role !== "owner") {
      return yield* new Forbidden({ action, message: "Only the owner manages sign-in" })
    }
    return actor.userId
  })

const loaded = (id: string) =>
  Effect.gen(function* () {
    const provider = (yield* AuthProviders).get(id)
    if (provider === undefined) return yield* new NotFound({ entity: "sign-in provider", id })
    return provider
  })

/** A provider's saved draft, checked: its settings, issuer and digest. */
const draftOf = (provider: AuthProvider) =>
  Effect.gen(function* () {
    const stored = yield* (yield* AuthStore).providerSettings(provider.id)
    const configured = yield* provider.configure(yield* openSettings(provider.id, stored.settings))
    return {
      ...stored,
      settings: configured.settings,
      issuer: configured.issuer,
      digest: configDigest(provider.id, configured.issuer, configured.settings),
    }
  })

/** Why the workspace's second-factor policy forbids switching to `provider`, or null. */
const policyBlocker = (provider: AuthProvider, mfaByProvider: boolean) =>
  Effect.gen(function* () {
    const settings =
      (yield* (yield* IdentityReads).findWorkspaceSettings()) ?? defaultWorkspaceSettings
    if (settings.twoFactorPolicy === "off" || provider.reportsMfa || mfaByProvider) return null
    return "The workspace requires a second factor, and this provider cannot say whether one was used: record that the provider enforces it, or turn the policy off first"
  })

export const authOverview = Effect.gen(function* () {
  yield* requireOwner("auth.settings")
  const store = yield* AuthStore
  const providers = yield* AuthProviders
  const config = yield* AppConfig
  const state = yield* store.state()
  const infos: Array<ProviderInfo> = []
  for (const provider of providers.list()) {
    const stored = yield* store.providerSettings(provider.id)
    const draft = yield* draftOf(provider).pipe(Effect.option)
    infos.push({
      id: provider.id,
      label: provider.label,
      active: provider.id === state.provider,
      capabilities: capabilities(provider),
      fields: provider.fields,
      ...visibleSettings(provider, stored.settings),
      issuer: draft._tag === "Some" ? draft.value.issuer : null,
      digest: draft._tag === "Some" ? draft.value.digest : null,
      redirectUri:
        draft._tag === "Some" && provider.redirect !== undefined
          ? new URL(redirectCallbackPath(provider.id, draft.value.issuer), config.url).toString()
          : null,
      linkByEmail: stored.linkByEmail,
      mfaByProvider: stored.mfaByProvider,
    })
  }
  return {
    provider: state.provider,
    issuer: state.issuer,
    digest: state.digest,
    epoch: state.epoch,
    switchedAt: state.switchedAt,
    recoveryMode: providers.recoveryMode,
    providers: infos,
  } satisfies AuthOverview
})

export const saveProviderSettings = Command.make("auth.provider_settings_updated", {
  input: Schema.Struct({
    provider: Schema.String,
    update: Schema.Any,
    proof: Schema.UndefinedOr(Schema.String),
  }),
  output: Schema.Any,
  idempotent: false,
  authorize: () => Effect.asVoid(requireOwner("auth.settings")),
  run: ({ provider: id, update, proof }) =>
    Effect.gen(function* () {
      const input = update as UpdateProviderSettingsInput
      yield* consumeProof(proof, "auth.settings")
      const store = yield* AuthStore
      const provider = yield* loaded(id)
      const before = yield* store.providerSettings(id)
      const opened = yield* openSettings(id, before.settings)
      const merged = withKeptSecrets(provider, input.settings, opened)
      const configured = yield* provider.configure(merged.settings)
      // A secret goes only to the address it was entered for (an issuer, a service).
      const [kept] = merged.kept
      if (kept !== undefined) {
        const previous = yield* provider.configure(opened).pipe(
          Effect.map((stored) => stored.issuer),
          Effect.catch(() => Effect.succeed(null)),
        )
        if (previous !== configured.issuer) {
          return yield* new ValidationError({
            field: kept,
            message: "The address changed: enter the secret for it again",
          })
        }
      }
      const next = {
        provider: id,
        settings: yield* sealSettings(provider, configured.settings),
        linkByEmail: input.linkByEmail ?? before.linkByEmail,
        mfaByProvider: input.mfaByProvider ?? before.mfaByProvider,
      }
      yield* store.saveProviderSettings(next, yield* requireOwner("auth.settings"))
      const digest = configDigest(id, configured.issuer, configured.settings)
      const state = yield* store.state()
      // No digest in the trail: it is an unkeyed hash over the secrets too, so whoever reads the
      // trail could test guesses of a weak one offline.
      yield* record({
        action: "auth.provider_settings_updated",
        details: {
          provider: id,
          issuer: configured.issuer,
          linkByEmail: next.linkByEmail,
          mfaByProvider: next.mfaByProvider,
        },
      })
      return {
        issuer: configured.issuer,
        digest,
        switchNeeded: state.provider !== id || state.digest !== digest,
      } satisfies ProviderSettingsSaved
    }),
})

/**
 * Keeps a test sign-in for a switch: `identity` must be the owner's (or no one's yet). Returns why
 * not, or null.
 */
export const recordTest = (input: {
  readonly provider: AuthProvider
  readonly digest: string
  /** The draft settings tested. */
  readonly settings: ProviderSettings
  readonly identity: ProvenIdentity
  readonly owner: { readonly userId: UserId; readonly sessionId: string }
  readonly passwordHash: string | null
}) =>
  Effect.gen(function* () {
    const store = yield* AuthStore
    const { provider, identity, owner } = input
    // A test signs nobody in, whatever its outcome: the provider's own session ends at once.
    if (identity.sessionRef !== null && provider.endSession !== undefined) {
      yield* provider.endSession(identity.sessionRef, input.settings).pipe(Effect.ignore)
    }
    const bySubject = yield* store.findLinkBySubject(provider.id, identity.issuer, identity.subject)
    if (bySubject !== undefined && bySubject.userId !== owner.userId) return "other_account"
    const byUser = yield* store.findLinkByUser(provider.id, identity.issuer, owner.userId)
    if (byUser !== undefined && byUser.subject !== identity.subject) return "other_account"
    // Not linked yet: the provider must vouch that it is the owner's own address, or the switch
    // would hand the owner's account to whoever signed in for the test.
    if (bySubject === undefined && byUser === undefined && provider.id !== BUILTIN_PROVIDER) {
      const self = (yield* store.listCandidates()).find((person) => person.userId === owner.userId)
      if (
        self === undefined ||
        !identity.emailVerified ||
        identity.email === null ||
        normalizeEmail(identity.email) !== self.email
      ) {
        return "other_account"
      }
    }
    yield* store.insertToken({
      kind: "test",
      tokenHash: sha256Hex(generateToken()),
      userId: owner.userId,
      sessionId: owner.sessionId,
      data: {
        provider: provider.id,
        digest: input.digest,
        issuer: identity.issuer,
        subject: identity.subject,
        ...(input.passwordHash === null ? {} : { passwordHash: input.passwordHash }),
      },
      authEpoch: (yield* store.state()).epoch,
      expiresAt: new Date(Date.now() + TEST_MS),
    })
    return null
  })

/** The owner signs in with a provider's draft configuration, without a session coming of it. */
export const testSignIn = (id: string, input: TestSignInInput, request: ProviderRequest) =>
  Effect.gen(function* () {
    const ownerId = yield* requireOwner("auth.settings")
    const session = yield* CurrentSession
    const provider = yield* loaded(id)
    const draft = yield* draftOf(provider)
    const owner = { userId: ownerId, sessionId: session.id }
    const testedAt = new Date()
    if (input._tag === "NewPassword") {
      if (id !== BUILTIN_PROVIDER) {
        return yield* new ValidationError({
          message: "Only the built-in provider takes a new password as its test",
          field: "password",
        })
      }
      yield* assertPasswordAllowed(input.password)
      const passwordHash = yield* (yield* PasswordHasher).hash(input.password)
      const problem = yield* recordTest({
        provider,
        digest: draft.digest,
        settings: draft.settings,
        identity: {
          issuer: BUILTIN_ISSUER,
          subject: ownerId,
          email: null,
          emailVerified: false,
          name: null,
          mfaAt: null,
          sessionRef: null,
        },
        owner,
        passwordHash,
      })
      if (problem !== null) return yield* refusedTest(problem)
      return { digest: draft.digest, subject: ownerId, testedAt } satisfies TestSignInResult
    }
    if (provider.signInCredentials === undefined) {
      return yield* new ValidationError({
        message: "Test this provider through its redirect sign-in",
        field: "provider",
      })
    }
    // A test is a way to try the owner's password too: it counts like a reauthentication.
    yield* passwordGuessesLeft(ownerId)
    const step = yield* provider.signInCredentials(
      { email: input.email, password: input.password },
      draft.settings,
      request,
    )
    if (step._tag === "Limited") {
      return yield* new RateLimited({ retryAfterSeconds: step.retryAfterSeconds })
    }
    if (step._tag === "Invalid") {
      yield* countRefusedPassword(ownerId, "auth.settings", "The test sign-in was refused")
    }
    if (step._tag !== "Proven") {
      return yield* new ValidationError({
        message:
          step._tag === "SecondFactor"
            ? "Test with an account the provider signs in without a second step"
            : "The provider refused these credentials",
        field: "password",
      })
    }
    if (step.identity.issuer !== draft.issuer) return yield* refusedTest("changed")
    const problem = yield* recordTest({
      provider,
      digest: draft.digest,
      settings: draft.settings,
      identity: step.identity,
      owner,
      passwordHash: null,
    })
    if (problem !== null) return yield* refusedTest(problem)
    return {
      digest: draft.digest,
      subject: step.identity.subject,
      testedAt,
    } satisfies TestSignInResult
  })

const refusedTest = (reason: string) =>
  new ValidationError({
    message:
      reason === "other_account"
        ? "That sign-in belongs to someone else, not to you"
        : "The provider's configuration changed during the test",
    field: "provider",
  })

/**
 * The owner's connection test of a provider's draft: what the provider tried and what to change.
 * A draft its own checks refuse answers with that problem as the one failed step.
 */
export const checkConnection = (id: string) =>
  Effect.gen(function* () {
    yield* requireOwner("auth.settings")
    const provider = yield* loaded(id)
    if (provider.checkConnection === undefined) {
      return yield* new ValidationError({
        message: "This sign-in provider has no connection test",
        field: "provider",
      })
    }
    const draft = yield* draftOf(provider).pipe(Effect.result)
    if (draft._tag === "Failure") {
      return {
        provider: id,
        ok: false,
        checks: [{ name: "Settings", ok: false, message: draft.failure.message }],
      } satisfies ConnectionReport
    }
    const checks = yield* provider.checkConnection(draft.success.settings)
    return {
      provider: id,
      ok: checks.every((check) => check.ok),
      checks,
    } satisfies ConnectionReport
  })

/** Who could sign in after a switch to the draft, as far as the provider lets anyone tell. */
export const dryRun = (id: string) =>
  Effect.gen(function* () {
    const ownerId = yield* requireOwner("auth.settings")
    const store = yield* AuthStore
    const provider = yield* loaded(id)
    const draft = yield* draftOf(provider)
    const links = new Map(
      (yield* store.listProviderLinks(id, draft.issuer)).map((link) => [link.userId, link]),
    )
    const subjects =
      provider.listSubjects === undefined ? null : yield* provider.listSubjects(draft.settings)
    const byEmail = new Map(
      (subjects ?? []).flatMap((subject) =>
        subject.email === null ? [] : [[normalizeEmail(subject.email), subject] as const],
      ),
    )
    const people: Array<DryRunPerson> = []
    for (const person of yield* store.listCandidates()) {
      const entry = (outcome: DryRunPerson["outcome"], reason: string | null = null) =>
        people.push({
          userId: person.userId,
          name: person.name,
          email: person.email,
          role: person.role,
          outcome,
          reason,
        })
      if (person.deactivatedAt !== null) entry("deactivated")
      else if (links.has(person.userId)) entry("linked")
      else if (subjects === null) entry("cannot_tell")
      else {
        const subject = byEmail.get(person.email)
        if (subject === undefined) entry("no_account")
        else {
          const problem = (yield* store.linkRemoved(id, draft.issuer, subject.subject))
            ? "Its link was removed; only an admin links it again"
            : yield* emailLinkProblem(subject, draft, person.userId)
          if (problem === null) entry("links_by_email")
          else entry("needs_admin", problem)
        }
      }
    }
    const test = yield* store.findTest(ownerId, id, new Date())
    return {
      provider: id,
      issuer: draft.issuer,
      digest: draft.digest,
      canListSubjects: subjects !== null,
      testedAt: test !== undefined && test.data["digest"] === draft.digest ? test.createdAt : null,
      people,
      blocker: yield* policyBlocker(provider, draft.mfaByProvider),
    } satisfies DryRunReport
  })

export const activateProvider = Command.make("auth.provider_switched", {
  input: Schema.Struct({
    provider: Schema.String,
    digest: Schema.String,
    proof: Schema.UndefinedOr(Schema.String),
  }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.asVoid(requireOwner("auth.settings")),
  run: ({ provider: id, digest, proof }) =>
    Effect.gen(function* () {
      const ownerId = yield* requireOwner("auth.settings")
      yield* consumeProof(proof, "auth.settings")
      const store = yield* AuthStore
      const session = yield* CurrentSession
      const provider = yield* loaded(id)
      const before = yield* store.lockState()
      const draft = yield* draftOf(provider)
      if (draft.digest !== digest) {
        return yield* new Conflict({ message: "The provider's settings changed; test them again" })
      }
      if (before.provider === id && before.digest === digest) {
        return yield* new Conflict({ message: "This configuration is already active" })
      }
      const now = new Date()
      const test = yield* store.findTest(ownerId, id, now)
      if (
        test === undefined ||
        test.data["digest"] !== digest ||
        test.sessionId !== session.id ||
        now.getTime() - test.createdAt.getTime() > TEST_MS
      ) {
        return yield* new ValidationError({
          message: "Sign in with this configuration as a test first (within 15 minutes)",
          field: "test",
        })
      }
      yield* store.consumeToken("test", test.tokenHash, now)
      const blocker = yield* policyBlocker(provider, draft.mfaByProvider)
      if (blocker !== null)
        return yield* new ValidationError({ message: blocker, field: "provider" })
      const subject = String(test.data["subject"])
      yield* store.updateState({
        provider: id,
        issuer: draft.issuer,
        settings: yield* sealSettings(provider, draft.settings),
        digest,
        epoch: before.epoch + 1,
      })
      const linked = yield* store.findLinkBySubject(id, draft.issuer, subject)
      // Linked to someone else since the test: switching on would leave the owner without a way in.
      if (linked !== undefined && linked.userId !== ownerId) {
        return yield* new Conflict({
          message: "The tested sign-in was linked to someone else meanwhile; test again",
        })
      }
      if (linked === undefined) {
        yield* store
          .insertLink({
            provider: id,
            issuer: draft.issuer,
            subject,
            userId: ownerId,
            linkedBy: "switch",
            linkedByUser: ownerId,
          })
          .pipe(Effect.orDie)
      }
      if (id === BUILTIN_PROVIDER && before.provider !== BUILTIN_PROVIDER) {
        yield* store.clearBuiltinCredentials()
      }
      const passwordHash = test.data["passwordHash"]
      if (typeof passwordHash === "string") {
        yield* store.setBuiltinPassword(ownerId, passwordHash)
      }
      yield* store.revokeAllSessions(now)
      yield* record({
        action: "auth.provider_switched",
        details: {
          from: { provider: before.provider, issuer: before.issuer },
          to: { provider: id, issuer: draft.issuer },
        },
      })
      yield* emit({
        _tag: "SessionsEnded",
        userIds: null,
        entityId: null,
        projectId: null,
        actorId: ownerId,
        version: null,
      })
    }),
})

/** Ends every session at once: after `rotate-secret`, a restore, or by the owner's choice. */
export const endAllSessions = Command.make("auth.sessions_ended", {
  input: Schema.Struct({ reason: Schema.String }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.void,
  run: ({ reason }) =>
    Effect.gen(function* () {
      const store = yield* AuthStore
      yield* store.raiseEpoch()
      yield* store.revokeAllSessions(new Date())
      yield* record({ action: "auth.sessions_ended", details: { reason } })
      yield* emit({
        _tag: "SessionsEnded",
        userIds: null,
        entityId: null,
        projectId: null,
        actorId: null,
        version: null,
      })
    }),
})

/** The owner's user id for CLI recovery: the given address, or the only active owner. */
export const findOwner = (email: string | undefined) =>
  Effect.gen(function* () {
    const owners = (yield* (yield* AuthStore).listCandidates()).filter(
      (person) =>
        person.role === "owner" &&
        person.deactivatedAt === null &&
        (email === undefined || person.email === normalizeEmail(email)),
    )
    return owners.length === 1 ? (owners[0]?.userId ?? null) : null
  })

/** An active member's user id by email, for a CLI code; null for anyone else. */
export const findActiveMember = (email: string) =>
  Effect.map(
    Effect.flatMap(Effect.service(AuthStore), (store) =>
      store.findCandidateByEmail(normalizeEmail(email)),
    ),
    (person) => (person === undefined || person.deactivatedAt !== null ? null : person.userId),
  )

/**
 * The owner links their own sign-in at the active provider from their latest test sign-in of
 * exactly the active configuration: the way out after `audit create-owner` or a recovery link,
 * when the owner has no link there and nobody else can make one. Needs a proof, like every change
 * to the sign-in settings; works from a recovery session.
 */
export const linkOwnerFromTest = Command.make("auth.owner_linked", {
  input: Schema.Struct({ provider: Schema.String, proof: Schema.UndefinedOr(Schema.String) }),
  output: Schema.Void,
  idempotent: false,
  authorize: () => Effect.asVoid(requireOwner("auth.settings")),
  run: ({ provider: id, proof }) =>
    Effect.gen(function* () {
      const ownerId = yield* requireOwner("auth.settings")
      yield* consumeProof(proof, "auth.settings")
      const store = yield* AuthStore
      const session = yield* CurrentSession
      const state = yield* store.lockState()
      if (state.provider !== id) {
        return yield* new ValidationError({
          message: "Link a sign-in of the active provider only",
          field: "provider",
        })
      }
      const now = new Date()
      const test = yield* store.findTest(ownerId, id, now)
      if (
        test === undefined ||
        test.data["digest"] !== state.digest ||
        test.sessionId !== session.id ||
        now.getTime() - test.createdAt.getTime() > TEST_MS
      ) {
        return yield* new ValidationError({
          message: "Sign in with the active configuration as a test first (within 15 minutes)",
          field: "test",
        })
      }
      yield* store.consumeToken("test", test.tokenHash, now)
      const subject = String(test.data["subject"])
      const taken = yield* store.findLinkBySubject(id, state.issuer, subject)
      if (taken !== undefined && taken.userId !== ownerId) {
        return yield* new Conflict({ message: "That sign-in is linked to someone else" })
      }
      const previous = yield* store.findLinkByUser(id, state.issuer, ownerId)
      if (previous !== undefined && previous.subject !== subject) {
        yield* store.deleteLink(previous.id)
      }
      if (taken === undefined) {
        yield* store
          .insertLink({
            provider: id,
            issuer: state.issuer,
            subject,
            userId: ownerId,
            linkedBy: "admin",
            linkedByUser: ownerId,
            confirmedAt: now,
            confirmedBy: "owner",
          })
          .pipe(Effect.orDie)
      }
      yield* record({
        action: "auth.identity_linked",
        entityId: ownerId,
        entityType: "user",
        details: { provider: id, issuer: state.issuer, subject, via: "owner_test" },
      })
    }),
})
