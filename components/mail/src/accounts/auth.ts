/**
 * How an account signs in to IMAP and SMTP. Only passwords (including app passwords) for now;
 * OAuth2 would add a variant here, its token refresh in `loadAuth`, and its mapping in
 * `imapAuth` and `smtpAuth`. Nothing else knows how authentication works.
 *
 * Secrets live only in `host.secrets`, never in tables, logs or answers.
 */
import type { ComponentSecrets } from "@audit/component-sdk/server"

export type MailAuth = {
  readonly kind: "password"
  readonly username: string
  readonly password: string
}

export type AuthKind = MailAuth["kind"]

const secretName = (accountId: string): string => `account/${accountId}/password`

export const imapAuth = (auth: MailAuth): { readonly user: string; readonly pass: string } => ({
  user: auth.username,
  pass: auth.password,
})

export const smtpAuth = (auth: MailAuth): { readonly user: string; readonly pass: string } => ({
  user: auth.username,
  pass: auth.password,
})

export class MissingCredentials extends Error {}

export const loadAuth = async (
  secrets: ComponentSecrets,
  account: { readonly id: string; readonly username: string; readonly authKind: AuthKind },
): Promise<MailAuth> => {
  const password = await secrets.get(secretName(account.id))
  if (password === null) throw new MissingCredentials("The account has no stored password")
  return { kind: account.authKind, username: account.username, password }
}

export const storeAuth = (
  secrets: ComponentSecrets,
  accountId: string,
  auth: MailAuth,
): Promise<void> => secrets.set(secretName(accountId), auth.password)

export const deleteAuth = (secrets: ComponentSecrets, accountId: string): Promise<void> =>
  secrets.delete(secretName(accountId))
