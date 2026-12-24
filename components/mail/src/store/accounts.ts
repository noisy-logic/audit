/**
 * Account rows. Every read for a request goes through `ownedAccount` or a query joined on
 * `accounts.user_id`, so an id from another person reads as missing.
 */
import type { ComponentQueries } from "@audit/component-sdk/server"
import type { AuthKind } from "../accounts/auth.ts"
import type { Endpoint, Security } from "../accounts/endpoints.ts"
import { IMAP_PORTS, SMTP_PORTS } from "../accounts/endpoints.ts"
import { notFound } from "../http/respond.ts"
import { isUuid } from "../http/validate.ts"

export type AccountState = "ok" | "auth_failed" | "unreachable" | "tls_failed" | "host_not_allowed"

export interface Account {
  readonly id: string
  readonly userId: string
  readonly email: string
  readonly displayName: string
  readonly username: string
  readonly authKind: AuthKind
  readonly imap: Endpoint
  readonly smtp: Endpoint
  readonly sentCopy: "append" | "provider"
  readonly state: AccountState
  readonly lastError: string | null
  readonly lastSyncAt: Date | null
  readonly stateChangedAt: Date
  /** Whether the IMAP server removes deleted messages (UIDPLUS); null until it was seen. */
  readonly expunges: boolean | null
  /** Plain text the page adds to new messages. */
  readonly signature: string
  /** Whether remote images load without asking, for every sender. */
  readonly remoteImages: "ask" | "always"
  readonly createdAt: Date
}

/**
 * A signature as plain text: no control or bidirectional-override characters (which can make
 * text read differently than it is), line breaks as `\n`, at most 2000 characters.
 */
export const cleanSignature = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/[\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, (char) =>
      char === "\n" || char === "\t" ? char : "",
    )
    .slice(0, 2000)
    .toWellFormed()

interface AccountRow {
  id: string
  user_id: string
  email: string
  display_name: string
  username: string
  auth_kind: AuthKind
  imap_host: string
  imap_port: number
  smtp_host: string
  smtp_port: number
  sent_copy: "append" | "provider"
  state: AccountState
  last_error: string | null
  last_sync_at: Date | string | null
  state_changed_at: Date | string
  expunges: boolean | null
  signature: string
  remote_images: "ask" | "always"
  created_at: Date | string
}

const toAccount = (row: AccountRow): Account => ({
  id: row.id,
  userId: row.user_id,
  email: row.email,
  displayName: row.display_name,
  username: row.username,
  authKind: row.auth_kind,
  imap: { host: row.imap_host, port: Number(row.imap_port) },
  smtp: { host: row.smtp_host, port: Number(row.smtp_port) },
  sentCopy: row.sent_copy,
  state: row.state,
  lastError: row.last_error,
  lastSyncAt: row.last_sync_at === null ? null : new Date(row.last_sync_at),
  stateChangedAt: new Date(row.state_changed_at),
  expunges: row.expunges,
  signature: row.signature,
  remoteImages: row.remote_images,
  createdAt: new Date(row.created_at),
})

/** The account as routes answer it. */
export interface AccountView {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly username: string
  readonly imap: Endpoint & { readonly security: Security }
  readonly smtp: Endpoint & { readonly security: Security }
  readonly sentCopy: "append" | "provider"
  readonly state: AccountState
  readonly lastError: string | null
  readonly lastSyncAt: string | null
  /**
   * False when the server can only mark deleted messages: they stay on the server, marked, until
   * another mail app removes them. Null until Mail has connected.
   */
  readonly deletesPermanently: boolean | null
  readonly signature: string
  readonly remoteImages: "ask" | "always"
  readonly createdAt: string
}

export const accountView = (account: Account): AccountView => ({
  id: account.id,
  email: account.email,
  displayName: account.displayName,
  username: account.username,
  imap: { ...account.imap, security: IMAP_PORTS[account.imap.port] ?? "tls" },
  smtp: { ...account.smtp, security: SMTP_PORTS[account.smtp.port] ?? "tls" },
  sentCopy: account.sentCopy,
  state: account.state,
  lastError: account.lastError,
  lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
  deletesPermanently: account.expunges,
  // Cleaned on the way out too, whatever an older version stored.
  signature: cleanSignature(account.signature),
  remoteImages: account.remoteImages,
  createdAt: account.createdAt.toISOString(),
})

export const accountById = async (db: ComponentQueries, id: string): Promise<Account | null> => {
  const [row] = await db.query<AccountRow>(`select * from accounts where id = $1`, [id])
  return row === undefined ? null : toAccount(row)
}

/** The person's account, or 404. */
export const ownedAccount = async (
  db: ComponentQueries,
  userId: string,
  id: string | undefined,
): Promise<Account> => {
  if (!isUuid(id)) throw notFound()
  const [row] = await db.query<AccountRow>(
    `select * from accounts where id = $1 and user_id = $2`,
    [id, userId],
  )
  if (row === undefined) throw notFound()
  return toAccount(row)
}

export const accountsOf = async (db: ComponentQueries, userId: string): Promise<Array<Account>> =>
  (
    await db.query<AccountRow>(
      `select * from accounts where user_id = $1 order by created_at, id`,
      [userId],
    )
  ).map(toAccount)

export const allAccounts = async (db: ComponentQueries): Promise<Array<Account>> =>
  (await db.query<AccountRow>(`select * from accounts order by created_at, id`)).map(toAccount)

export const insertAccount = async (
  db: ComponentQueries,
  account: Omit<
    Account,
    | "state"
    | "lastError"
    | "lastSyncAt"
    | "stateChangedAt"
    | "expunges"
    | "signature"
    | "remoteImages"
    | "createdAt"
  >,
): Promise<Account> => {
  const [row] = await db.query<AccountRow>(
    `insert into accounts (id, user_id, email, display_name, username, auth_kind, imap_host, imap_port,
                           smtp_host, smtp_port, sent_copy)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning *`,
    [
      account.id,
      account.userId,
      account.email,
      account.displayName,
      account.username,
      account.authKind,
      account.imap.host,
      account.imap.port,
      account.smtp.host,
      account.smtp.port,
      account.sentCopy,
    ],
  )
  if (row === undefined) throw new Error("Account insert returned nothing")
  return toAccount(row)
}

export const setAccountState = async (
  db: ComponentQueries,
  id: string,
  state: AccountState,
  lastError: string | null,
): Promise<void> => {
  await db.query(
    `update accounts
        set state_changed_at = case when state is distinct from $2 then now() else state_changed_at end,
            state = $2, last_error = $3
      where id = $1`,
    [id, state, lastError],
  )
}
