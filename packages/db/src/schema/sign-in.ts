/**
 * Core's side of signing in: which provider is active, the people its identities are linked to,
 * the sessions core issues, and short-lived single-use tokens (redirect state, reauthentication
 * proofs, recovery links, test sign-ins). Providers keep their own credentials (the built-in one in
 * `auth.ts`); nothing here depends on how a provider proves who someone is.
 */
import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { user } from "./auth.ts"
import { createdAt, id, timestamptz, updatedAt } from "./columns.ts"

const inList = (column: AnyPgColumn, values: ReadonlyArray<string>) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`

export const identityLinkSources = [
  "setup",
  "invite",
  "migration",
  "verified_email",
  "admin",
  "switch",
  "cli",
  "reset",
] as const

/** Who confirmed a link made by hand: the person from their own session, or the owner with a proof. */
export const identityLinkConfirmers = ["person", "owner"] as const

export const sessionScopes = ["full", "recovery"] as const

export const authTokenKinds = ["flow", "proof", "recovery", "reauth_code", "test"] as const

/**
 * The one row saying which provider signs people in. `settings` is the active configuration, its
 * `digest` covers provider, issuer and settings; `epoch` rises with every switch (and secret
 * rotation or restore), and every session, flow and token is checked against it, so all instances
 * agree at once without restarting.
 */
export const authState = pgTable(
  "auth_state",
  {
    id: smallint("id").primaryKey().default(1),
    provider: text("provider").notNull(),
    issuer: text("issuer").notNull(),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
    digest: text("digest").notNull(),
    epoch: integer("epoch").notNull().default(1),
    switchedAt: timestamptz("switched_at"),
    updatedAt: updatedAt(),
  },
  (t) => [check("auth_state_single_check", sql`${t.id} = 1`)],
)

/**
 * Owner-edited settings per provider: a draft of its configuration (made active only by a switch)
 * and two policies that apply at once.
 */
export const authProviderSettings = pgTable("auth_provider_settings", {
  provider: text("provider").primaryKey(),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  /** Whether an unlinked identity may be linked to an existing account by its verified email. */
  linkByEmail: boolean("link_by_email").notNull().default(false),
  /** The owner recorded that the provider itself enforces a second factor for everyone. */
  mfaByProvider: boolean("mfa_by_provider").notNull().default(false),
  updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
})

/** Who a provider's identity is. The issuer is part of the key: a new tenant is a new identity. */
export const identityLinks = pgTable(
  "identity_links",
  {
    id: id(),
    provider: text("provider").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    linkedBy: text("linked_by").notNull().$type<(typeof identityLinkSources)[number]>(),
    linkedByUser: uuid("linked_by_user").references(() => user.id, { onDelete: "set null" }),
    /** Null while a link someone other than the owner made by hand waits for confirmation. */
    confirmedAt: timestamptz("confirmed_at").defaultNow(),
    confirmedBy: text("confirmed_by").$type<(typeof identityLinkConfirmers)[number]>(),
    createdAt: createdAt(),
  },
  (t) => [
    unique("identity_links_subject_uq").on(t.provider, t.issuer, t.subject),
    unique("identity_links_user_uq").on(t.provider, t.issuer, t.userId),
    index("identity_links_user_idx").on(t.userId),
    check("identity_links_source_check", inList(t.linkedBy, identityLinkSources)),
    check("identity_links_confirmer_check", inList(t.confirmedBy, identityLinkConfirmers)),
  ],
)

/**
 * Identities whose link the person or an admin removed. They never link again by address or
 * invite, only by hand: otherwise "link by verified email" would undo the removal at the next
 * sign-in. Gone with the account they were linked to.
 */
export const identityLinkRemovals = pgTable(
  "identity_link_removals",
  {
    provider: text("provider").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    removedAt: timestamptz("removed_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.provider, t.issuer, t.subject] }),
    index("identity_link_removals_user_idx").on(t.userId),
  ],
)

/**
 * A session core issued after a provider proved an identity. The cookie holds a random token whose
 * hash is `token_hash`; `bound_ip` and `bound_ua` are keyed digests of the browser's network and
 * user agent (see docs/security.md).
 */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: id(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    scope: text("scope").notNull().default("full").$type<(typeof sessionScopes)[number]>(),
    provider: text("provider").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    providerSessionRef: text("provider_session_ref"),
    mfaAt: timestamptz("mfa_at"),
    authEpoch: integer("auth_epoch").notNull(),
    revalidateAfter: timestamptz("revalidate_after"),
    boundIp: text("bound_ip").notNull(),
    boundUa: text("bound_ua").notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
    revokedAt: timestamptz("revoked_at"),
    /** `signed_out`: the person ended it themselves, so their unsaved edits may still be saved. */
    revokedReason: text("revoked_reason"),
  },
  (t) => [
    index("auth_sessions_user_idx").on(t.userId),
    check("auth_sessions_scope_check", inList(t.scope, sessionScopes)),
  ],
)

/** Single-use secrets, stored hashed, each valid for one epoch and a few minutes. */
export const authTokens = pgTable(
  "auth_tokens",
  {
    id: id(),
    kind: text("kind").notNull().$type<(typeof authTokenKinds)[number]>(),
    tokenHash: text("token_hash").notNull().unique(),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references(() => authSessions.id, { onDelete: "cascade" }),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    authEpoch: integer("auth_epoch").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    usedAt: timestamptz("used_at"),
  },
  (t) => [
    index("auth_tokens_expires_idx").on(t.expiresAt),
    check("auth_tokens_kind_check", inList(t.kind, authTokenKinds)),
  ],
)
