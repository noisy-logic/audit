/**
 * Core's sign-in state over Postgres: the active provider, links, sessions and single-use tokens.
 * Revoking also deletes the built-in provider's own session rows, which share this database, so a
 * revoked person's provider cookie is dead in the same transaction.
 */
import {
  type AuthStateRecord,
  AuthStore,
  type AuthTokenRecord,
  type LinkCandidate,
  type LinkRecord,
  type SessionRecord,
} from "@audit/application/auth/ports"
import {
  account,
  authProviderSettings,
  authSessions,
  authState,
  authTokens,
  identityLinkRemovals,
  identityLinks,
  passkey,
  pushSubscriptions,
  session,
  twoFactor,
  user,
  userProfiles,
  verification,
  workspaceMembers,
} from "@audit/db/schema"
import { RESET_IDENTIFIER_PREFIX } from "@audit/application/identity/reset-token"
import { BUILTIN_PROVIDER } from "@audit/domain/auth/schema"
import type { UserId } from "@audit/domain/ids"
import { and, desc, eq, gt, inArray, isNull, like, ne, notInArray, sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Db } from "../database.ts"
import { uniqueViolation } from "./errors.ts"

const toState = (row: typeof authState.$inferSelect): AuthStateRecord => ({
  provider: row.provider,
  issuer: row.issuer,
  settings: row.settings,
  digest: row.digest,
  epoch: row.epoch,
  switchedAt: row.switchedAt,
})

const toSession = (row: typeof authSessions.$inferSelect): SessionRecord => ({
  id: row.id,
  userId: row.userId as UserId,
  scope: row.scope,
  provider: row.provider,
  issuer: row.issuer,
  subject: row.subject,
  providerSessionRef: row.providerSessionRef,
  mfaAt: row.mfaAt,
  authEpoch: row.authEpoch,
  revalidateAfter: row.revalidateAfter,
  boundIp: row.boundIp,
  boundUa: row.boundUa,
  ipAddress: row.ipAddress,
  userAgent: row.userAgent,
  createdAt: row.createdAt,
  lastSeenAt: row.lastSeenAt,
  expiresAt: row.expiresAt,
  revokedAt: row.revokedAt,
  revokedReason: row.revokedReason,
})

/**
 * The built-in provider's own session ids among `rows`. Only those name a row of its `session`
 * table; another provider's reference is its own (a component's is sealed text).
 */
const builtinRefs = (
  rows: ReadonlyArray<{ readonly provider: string; readonly ref: string | null }>,
) => rows.flatMap((row) => (row.provider === BUILTIN_PROVIDER && row.ref !== null ? [row.ref] : []))

const toLink = (row: typeof identityLinks.$inferSelect): LinkRecord => ({
  id: row.id,
  provider: row.provider,
  issuer: row.issuer,
  subject: row.subject,
  userId: row.userId as UserId,
  linkedBy: row.linkedBy,
  confirmedAt: row.confirmedAt,
  confirmedBy: row.confirmedBy,
  createdAt: row.createdAt,
})

const toToken = (row: typeof authTokens.$inferSelect): AuthTokenRecord => ({
  id: row.id,
  kind: row.kind,
  userId: row.userId as UserId | null,
  sessionId: row.sessionId,
  data: row.data,
  authEpoch: row.authEpoch,
  createdAt: row.createdAt,
  expiresAt: row.expiresAt,
})

export const AuthStoreLive = Layer.effect(
  AuthStore,
  Effect.gen(function* () {
    const db = yield* Db

    const readState = (lock: "update" | "share" | null) =>
      Effect.gen(function* () {
        const query = db.select().from(authState).where(eq(authState.id, 1))
        const [row] = yield* lock === null ? query : query.for(lock)
        if (row === undefined) return yield* Effect.die(new Error("auth_state has no row"))
        return toState(row)
      }).pipe(Effect.orDie)

    const candidates = db
      .select({
        userId: user.id,
        email: user.email,
        name: userProfiles.displayName,
        role: workspaceMembers.role,
        deactivatedAt: userProfiles.deactivatedAt,
      })
      .from(workspaceMembers)
      .innerJoin(user, eq(user.id, workspaceMembers.userId))
      .innerJoin(userProfiles, eq(userProfiles.userId, workspaceMembers.userId))

    const toCandidate = (row: {
      userId: string
      email: string
      name: string
      role: LinkCandidate["role"]
      deactivatedAt: Date | null
    }): LinkCandidate => ({ ...row, userId: row.userId as UserId })

    /** Devices trusted to skip the built-in second factor; `null`: everyone's. */
    const forgetTrustedDevices = (userId: UserId | null) =>
      db
        .delete(verification)
        .where(
          and(
            like(verification.identifier, "trust-device-%"),
            userId === null ? undefined : eq(verification.value, userId),
          ),
        )
        .pipe(Effect.asVoid)

    /** Built-in passwords, passkeys, second factors and reset tokens; `null`: everyone's. */
    const clearBuiltin = (userId: UserId | null) =>
      Effect.gen(function* () {
        const mine = <T>(column: T) => (userId === null ? undefined : eq(column as never, userId))
        yield* db
          .update(account)
          .set({ password: null })
          .where(and(eq(account.providerId, "credential"), mine(account.userId)))
        yield* db.delete(passkey).where(mine(passkey.userId))
        yield* db.delete(twoFactor).where(mine(twoFactor.userId))
        yield* db.update(user).set({ twoFactorEnabled: false }).where(mine(user.id))
        yield* forgetTrustedDevices(userId)
        yield* db
          .delete(verification)
          .where(
            and(
              like(verification.identifier, `${RESET_IDENTIFIER_PREFIX}%`),
              userId === null ? undefined : eq(verification.value, userId),
            ),
          )
        yield* db.delete(session).where(mine(session.userId))
      })

    return AuthStore.of({
      state: () => readState(null),
      lockState: () => readState("update"),
      shareState: () => readState("share"),
      forgetTrustedDevices: (userId) => forgetTrustedDevices(userId).pipe(Effect.orDie),
      lockPerson: (userId) =>
        db
          .select({ id: user.id })
          .from(user)
          .where(eq(user.id, userId))
          .for("share")
          .pipe(Effect.asVoid, Effect.orDie),
      updateState: (state) =>
        db
          .update(authState)
          .set({ ...state, settings: { ...state.settings }, switchedAt: new Date() })
          .where(eq(authState.id, 1))
          .pipe(Effect.asVoid, Effect.orDie),
      raiseEpoch: () =>
        db
          .update(authState)
          .set({ epoch: sql`${authState.epoch} + 1`, updatedAt: new Date() })
          .where(eq(authState.id, 1))
          .returning({ epoch: authState.epoch })
          .pipe(
            Effect.map((rows) => rows[0]?.epoch ?? 0),
            Effect.orDie,
          ),

      providerSettings: (provider) =>
        db
          .select()
          .from(authProviderSettings)
          .where(eq(authProviderSettings.provider, provider))
          .pipe(
            Effect.map(([row]) => ({
              provider,
              settings: row?.settings ?? {},
              linkByEmail: row?.linkByEmail ?? false,
              mfaByProvider: row?.mfaByProvider ?? false,
            })),
            Effect.orDie,
          ),
      listProviderSettings: () =>
        db
          .select()
          .from(authProviderSettings)
          .pipe(
            Effect.map((rows) =>
              rows.map((row) => ({
                provider: row.provider,
                settings: row.settings,
                linkByEmail: row.linkByEmail,
                mfaByProvider: row.mfaByProvider,
              })),
            ),
            Effect.orDie,
          ),
      replaceSettings: (provider, settings) =>
        (provider === null
          ? db
              .update(authState)
              .set({ settings: { ...settings } })
              .where(eq(authState.id, 1))
          : db
              .update(authProviderSettings)
              .set({ settings: { ...settings } })
              .where(eq(authProviderSettings.provider, provider))
        ).pipe(Effect.asVoid, Effect.orDie),
      saveProviderSettings: (record, updatedBy) =>
        db
          .insert(authProviderSettings)
          .values({ ...record, settings: { ...record.settings }, updatedBy })
          .onConflictDoUpdate({
            target: authProviderSettings.provider,
            set: {
              settings: { ...record.settings },
              linkByEmail: record.linkByEmail,
              mfaByProvider: record.mfaByProvider,
              updatedBy,
              updatedAt: new Date(),
            },
          })
          .pipe(Effect.asVoid, Effect.orDie),

      findSession: (tokenHash) =>
        db
          .select({
            session: authSessions,
            state: authState,
            role: workspaceMembers.role,
            deactivatedAt: userProfiles.deactivatedAt,
          })
          .from(authSessions)
          .innerJoin(authState, eq(authState.id, 1))
          .leftJoin(workspaceMembers, eq(workspaceMembers.userId, authSessions.userId))
          .leftJoin(userProfiles, eq(userProfiles.userId, authSessions.userId))
          .where(eq(authSessions.tokenHash, tokenHash))
          .pipe(
            Effect.map(([row]) =>
              row === undefined
                ? undefined
                : {
                    session: toSession(row.session),
                    state: toState(row.state),
                    member:
                      row.role === null
                        ? null
                        : { role: row.role, deactivatedAt: row.deactivatedAt ?? null },
                  },
            ),
            Effect.orDie,
          ),
      findSessionById: (id) =>
        db
          .select()
          .from(authSessions)
          .where(eq(authSessions.id, id))
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toSession(row))),
            Effect.orDie,
          ),
      insertSession: ({ tokenHash, ...input }) =>
        db
          .insert(authSessions)
          .values({ ...input, tokenHash })
          .returning()
          .pipe(
            Effect.map(([row]) => toSession(row!)),
            Effect.orDie,
          ),
      // Also the person's "Last seen": written with the session, so at most once an interval.
      touchSession: (id, at) =>
        Effect.gen(function* () {
          const [touched] = yield* db
            .update(authSessions)
            .set({ lastSeenAt: at })
            .where(eq(authSessions.id, id))
            .returning({ userId: authSessions.userId })
          if (touched === undefined) return
          yield* db
            .update(userProfiles)
            .set({ lastSeenAt: at })
            .where(eq(userProfiles.userId, touched.userId))
        }).pipe(Effect.orDie),
      rebindSession: (id, binding) =>
        db
          .update(authSessions)
          .set(binding)
          .where(eq(authSessions.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      setSessionMfa: (id, at) =>
        db
          .update(authSessions)
          .set({ mfaAt: at })
          .where(eq(authSessions.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      clearUserMfa: (userId) =>
        db
          .update(authSessions)
          .set({ mfaAt: null })
          .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt)))
          .pipe(Effect.asVoid, Effect.orDie),
      setRevalidateAfter: (id, at) =>
        db
          .update(authSessions)
          .set({ revalidateAfter: at })
          .where(eq(authSessions.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      setProviderSessionRef: (id, ref) =>
        db
          .update(authSessions)
          .set({ providerSessionRef: ref })
          .where(eq(authSessions.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      revokeSession: (id, at, reason) =>
        Effect.gen(function* () {
          const [row] = yield* db
            .update(authSessions)
            .set({ revokedAt: at, revokedReason: reason ?? null })
            .where(and(eq(authSessions.id, id), isNull(authSessions.revokedAt)))
            .returning({
              provider: authSessions.provider,
              ref: authSessions.providerSessionRef,
            })
          return row
        }).pipe(Effect.orDie),
      revokeUserSessions: (userId, at, exceptId) =>
        Effect.gen(function* () {
          // Waits for a sign-in of this person in progress (`lockPerson`), then ends its session too.
          yield* db.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update")
          const ended = yield* db
            .update(authSessions)
            .set({ revokedAt: at })
            .where(
              and(
                eq(authSessions.userId, userId),
                isNull(authSessions.revokedAt),
                exceptId === undefined ? undefined : ne(authSessions.id, exceptId),
              ),
            )
            .returning({
              provider: authSessions.provider,
              ref: authSessions.providerSessionRef,
            })
          const kept =
            exceptId === undefined
              ? []
              : yield* db
                  .select({ provider: authSessions.provider, ref: authSessions.providerSessionRef })
                  .from(authSessions)
                  .where(eq(authSessions.id, exceptId))
          const keptRefs = builtinRefs(kept)
          yield* db
            .delete(session)
            .where(
              and(
                eq(session.userId, userId),
                keptRefs.length === 0 ? undefined : notInArray(session.id, keptRefs),
              ),
            )
          return ended
        }).pipe(Effect.orDie),
      revokeAllSessions: (at) =>
        Effect.gen(function* () {
          yield* db
            .update(authSessions)
            .set({ revokedAt: at })
            .where(isNull(authSessions.revokedAt))
          yield* db.delete(session)
        }).pipe(Effect.orDie),
      listSessions: (userId, now) =>
        db
          .select()
          .from(authSessions)
          .where(
            and(
              eq(authSessions.userId, userId),
              isNull(authSessions.revokedAt),
              gt(authSessions.expiresAt, now),
            ),
          )
          .orderBy(desc(authSessions.createdAt))
          .pipe(
            Effect.map((rows) => rows.map(toSession)),
            Effect.orDie,
          ),

      findLinkBySubject: (provider, issuer, subject) =>
        db
          .select()
          .from(identityLinks)
          .where(
            and(
              eq(identityLinks.provider, provider),
              eq(identityLinks.issuer, issuer),
              eq(identityLinks.subject, subject),
            ),
          )
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toLink(row))),
            Effect.orDie,
          ),
      findLinkByUser: (provider, issuer, userId) =>
        db
          .select()
          .from(identityLinks)
          .where(
            and(
              eq(identityLinks.provider, provider),
              eq(identityLinks.issuer, issuer),
              eq(identityLinks.userId, userId),
            ),
          )
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toLink(row))),
            Effect.orDie,
          ),
      findLink: (id) =>
        db
          .select()
          .from(identityLinks)
          .where(eq(identityLinks.id, id))
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toLink(row))),
            Effect.orDie,
          ),
      listLinks: (userId) =>
        db
          .select()
          .from(identityLinks)
          .where(eq(identityLinks.userId, userId))
          .orderBy(identityLinks.createdAt)
          .pipe(
            Effect.map((rows) => rows.map(toLink)),
            Effect.orDie,
          ),
      listProviderLinks: (provider, issuer) =>
        db
          .select()
          .from(identityLinks)
          .where(and(eq(identityLinks.provider, provider), eq(identityLinks.issuer, issuer)))
          .pipe(
            Effect.map((rows) => rows.map(toLink)),
            Effect.orDie,
          ),
      insertLink: (link) =>
        db
          .insert(identityLinks)
          .values(link)
          .returning()
          .pipe(
            Effect.map(([row]) => toLink(row!)),
            Effect.catch(uniqueViolation),
          ),
      deleteLink: (id) =>
        db.delete(identityLinks).where(eq(identityLinks.id, id)).pipe(Effect.asVoid, Effect.orDie),
      removeLink: (link, at) =>
        Effect.gen(function* () {
          yield* db.delete(identityLinks).where(eq(identityLinks.id, link.id))
          yield* db
            .insert(identityLinkRemovals)
            .values({
              provider: link.provider,
              issuer: link.issuer,
              subject: link.subject,
              userId: link.userId,
              removedAt: at,
            })
            .onConflictDoUpdate({
              target: [
                identityLinkRemovals.provider,
                identityLinkRemovals.issuer,
                identityLinkRemovals.subject,
              ],
              set: { userId: link.userId, removedAt: at },
            })
        }).pipe(Effect.orDie),
      linkRemoved: (provider, issuer, subject) =>
        db
          .select({ provider: identityLinkRemovals.provider })
          .from(identityLinkRemovals)
          .where(
            and(
              eq(identityLinkRemovals.provider, provider),
              eq(identityLinkRemovals.issuer, issuer),
              eq(identityLinkRemovals.subject, subject),
            ),
          )
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.orDie,
          ),
      confirmLink: (id, by, at) =>
        db
          .update(identityLinks)
          .set({ confirmedAt: at, confirmedBy: by })
          .where(eq(identityLinks.id, id))
          .pipe(Effect.asVoid, Effect.orDie),
      deleteProposedLinks: (userId) =>
        db
          .delete(identityLinks)
          .where(
            and(
              eq(identityLinks.userId, userId),
              eq(identityLinks.linkedBy, "admin"),
              sql`${identityLinks.confirmedBy} is distinct from 'owner'`,
            ),
          )
          .returning()
          .pipe(
            Effect.map((rows) => rows.map(toLink)),
            Effect.orDie,
          ),
      revokeLinkSessions: (userId, link, at) =>
        Effect.gen(function* () {
          const ended = yield* db
            .update(authSessions)
            .set({ revokedAt: at })
            .where(
              and(
                eq(authSessions.userId, userId),
                eq(authSessions.provider, link.provider),
                eq(authSessions.issuer, link.issuer),
                eq(authSessions.subject, link.subject),
                isNull(authSessions.revokedAt),
              ),
            )
            .returning({ provider: authSessions.provider, ref: authSessions.providerSessionRef })
          const refs = builtinRefs(ended)
          if (refs.length > 0) yield* db.delete(session).where(inArray(session.id, refs))
          return ended
        }).pipe(Effect.orDie),

      findCandidateByEmail: (email) =>
        candidates.where(and(eq(user.email, email), isNull(userProfiles.deletedAt))).pipe(
          Effect.map(([row]) => (row === undefined ? undefined : toCandidate(row))),
          Effect.orDie,
        ),
      listCandidates: () =>
        candidates.where(isNull(userProfiles.deletedAt)).pipe(
          Effect.map((rows) => rows.map(toCandidate)),
          Effect.orDie,
        ),
      markEmailProven: (userId, at) =>
        db
          .update(user)
          .set({ emailProvenAt: at })
          .where(eq(user.id, userId))
          .pipe(Effect.asVoid, Effect.orDie),

      revokeCredentials: (userId) =>
        Effect.gen(function* () {
          yield* clearBuiltin(userId)
          yield* db
            .update(userProfiles)
            .set({ icalTokenHash: null })
            .where(eq(userProfiles.userId, userId))
          yield* db.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId))
          yield* db
            .delete(authTokens)
            .where(and(eq(authTokens.userId, userId), isNull(authTokens.usedAt)))
        }).pipe(Effect.orDie),
      clearBuiltinCredentials: () => clearBuiltin(null).pipe(Effect.orDie),
      setBuiltinPassword: (userId, passwordHash) =>
        Effect.gen(function* () {
          const updated = yield* db
            .update(account)
            .set({ password: passwordHash, updatedAt: new Date() })
            .where(and(eq(account.userId, userId), eq(account.providerId, "credential")))
            .returning({ id: account.id })
          if (updated.length > 0) return
          yield* db
            .insert(account)
            .values({ accountId: userId, providerId: "credential", userId, password: passwordHash })
        }).pipe(Effect.orDie),

      insertToken: (token) =>
        db
          .insert(authTokens)
          .values({ ...token, data: { ...token.data } })
          .pipe(Effect.asVoid, Effect.orDie),
      consumeToken: (kind, tokenHash, now) =>
        db
          .update(authTokens)
          .set({ usedAt: now })
          .where(
            and(
              eq(authTokens.kind, kind),
              eq(authTokens.tokenHash, tokenHash),
              isNull(authTokens.usedAt),
              gt(authTokens.expiresAt, now),
            ),
          )
          .returning()
          .pipe(
            Effect.map(([row]) => (row === undefined ? undefined : toToken(row))),
            Effect.orDie,
          ),
      findTest: (userId, provider, now) =>
        db
          .select()
          .from(authTokens)
          .where(
            and(
              eq(authTokens.kind, "test"),
              eq(authTokens.userId, userId),
              sql`${authTokens.data} ->> 'provider' = ${provider}`,
              isNull(authTokens.usedAt),
              gt(authTokens.expiresAt, now),
            ),
          )
          .orderBy(desc(authTokens.createdAt))
          .limit(1)
          .pipe(
            Effect.map(([row]) =>
              row === undefined ? undefined : { ...toToken(row), tokenHash: row.tokenHash },
            ),
            Effect.orDie,
          ),
      deleteExpiredTokens: (now) =>
        db
          .delete(authTokens)
          .where(sql`${authTokens.expiresAt} < ${now}`)
          .pipe(Effect.asVoid, Effect.orDie),
      backfillBuiltinLinks: () =>
        db
          .execute(
            sql`insert into identity_links (provider, issuer, subject, user_id, linked_by)
              select 'builtin', 'audit', u.id::text, u.id, 'migration'
              from "user" u join user_profiles p on p.user_id = u.id
              where p.deleted_at is null
                and not exists (select 1 from identity_links l where l.user_id = u.id)
                and exists (
                  select 1 from account a
                  where a.user_id = u.id and a.provider_id = 'credential' and a.password is not null)
              on conflict do nothing`,
          )
          .pipe(Effect.asVoid, Effect.orDie),
      deleteEndedSessions: (before) =>
        db
          .delete(authSessions)
          .where(
            sql`${authSessions.revokedAt} < ${before} or ${authSessions.expiresAt} < ${before}`,
          )
          .pipe(Effect.asVoid, Effect.orDie),
    })
  }),
)
