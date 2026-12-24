/**
 * Server settings for an address: built-in presets by domain, then by the domain's MX hosts (for
 * custom domains at a known provider), then RFC 6186 SRV records. The host names found here are
 * still checked with `resolvePublic` when the account connects.
 */
import { resolveMx, resolveSrv } from "node:dns/promises"
import type { Endpoint } from "./endpoints.ts"
import { hostName } from "./endpoints.ts"

/** DNS lookups, injected so tests never reach real DNS. */
export interface Discovery {
  readonly mx: (domain: string) => Promise<ReadonlyArray<string>>
  readonly srv: (
    name: string,
  ) => Promise<ReadonlyArray<{ readonly name: string; readonly port: number }>>
}

export const systemDiscovery: Discovery = {
  mx: async (domain) => (await resolveMx(domain)).map((record) => record.exchange),
  srv: async (name) =>
    (await resolveSrv(name)).map((record) => ({ name: record.name, port: record.port })),
}

/**
 * How a provider takes passwords: `password` (the account password works), `app-password` (only a
 * generated app password works, usually with two-step verification on) or `oauth-only` (passwords
 * are refused; not supported yet).
 */
export type PasswordPolicy = "password" | "app-password" | "oauth-only"

export interface ProviderSettings {
  readonly id: string
  readonly name: string
  readonly imap: Endpoint
  readonly smtp: Endpoint
  /** Whether the provider files sent mail in Sent itself (`provider`) or the client must (`append`). */
  readonly sentCopy: "provider" | "append"
  readonly passwords: PasswordPolicy
}

interface Preset extends ProviderSettings {
  readonly domains: ReadonlyArray<string>
  /** MX host suffixes that identify a custom domain hosted at the provider. */
  readonly mx: ReadonlyArray<string>
}

const PRESETS: ReadonlyArray<Preset> = [
  {
    id: "gmail",
    name: "Gmail",
    domains: ["gmail.com", "googlemail.com"],
    mx: ["google.com", "googlemail.com"],
    imap: { host: "imap.gmail.com", port: 993 },
    smtp: { host: "smtp.gmail.com", port: 465 },
    sentCopy: "provider",
    passwords: "app-password",
  },
  {
    id: "microsoft",
    name: "Outlook.com and Microsoft 365",
    domains: ["outlook.com", "hotmail.com", "live.com", "msn.com", "outlook.de", "hotmail.co.uk"],
    mx: ["outlook.com"],
    imap: { host: "outlook.office365.com", port: 993 },
    smtp: { host: "smtp.office365.com", port: 587 },
    sentCopy: "provider",
    passwords: "oauth-only",
  },
  {
    id: "yahoo",
    name: "Yahoo Mail",
    domains: ["yahoo.com", "ymail.com", "rocketmail.com", "yahoo.co.uk", "yahoo.de", "yahoo.fr"],
    mx: ["yahoodns.net"],
    imap: { host: "imap.mail.yahoo.com", port: 993 },
    smtp: { host: "smtp.mail.yahoo.com", port: 465 },
    sentCopy: "append",
    passwords: "app-password",
  },
  {
    id: "aol",
    name: "AOL Mail",
    domains: ["aol.com"],
    mx: [],
    imap: { host: "imap.aol.com", port: 993 },
    smtp: { host: "smtp.aol.com", port: 465 },
    sentCopy: "append",
    passwords: "app-password",
  },
  {
    id: "icloud",
    name: "iCloud Mail",
    domains: ["icloud.com", "me.com", "mac.com"],
    mx: ["mail.icloud.com"],
    imap: { host: "imap.mail.me.com", port: 993 },
    smtp: { host: "smtp.mail.me.com", port: 587 },
    sentCopy: "append",
    passwords: "app-password",
  },
  {
    id: "fastmail",
    name: "Fastmail",
    domains: ["fastmail.com", "fastmail.fm"],
    mx: ["messagingengine.com"],
    imap: { host: "imap.fastmail.com", port: 993 },
    smtp: { host: "smtp.fastmail.com", port: 465 },
    sentCopy: "append",
    passwords: "app-password",
  },
  {
    id: "zoho",
    name: "Zoho Mail",
    domains: ["zoho.com", "zohomail.com"],
    mx: ["zoho.com"],
    imap: { host: "imap.zoho.com", port: 993 },
    smtp: { host: "smtp.zoho.com", port: 465 },
    sentCopy: "append",
    passwords: "password",
  },
  {
    id: "gmx",
    name: "GMX",
    domains: ["gmx.com", "gmx.net", "gmx.de", "gmx.at", "gmx.ch"],
    mx: ["gmx.net"],
    imap: { host: "imap.gmx.net", port: 993 },
    smtp: { host: "mail.gmx.net", port: 465 },
    sentCopy: "append",
    passwords: "password",
  },
  {
    id: "webde",
    name: "WEB.DE",
    domains: ["web.de"],
    mx: ["web.de"],
    imap: { host: "imap.web.de", port: 993 },
    smtp: { host: "smtp.web.de", port: 587 },
    sentCopy: "append",
    passwords: "password",
  },
  {
    id: "mailbox-org",
    name: "mailbox.org",
    domains: ["mailbox.org"],
    mx: ["mailbox.org"],
    imap: { host: "imap.mailbox.org", port: 993 },
    smtp: { host: "smtp.mailbox.org", port: 465 },
    sentCopy: "append",
    passwords: "password",
  },
  {
    id: "posteo",
    name: "Posteo",
    domains: ["posteo.de", "posteo.net"],
    mx: ["posteo.de"],
    imap: { host: "posteo.de", port: 993 },
    smtp: { host: "posteo.de", port: 465 },
    sentCopy: "append",
    passwords: "password",
  },
  {
    id: "yandex",
    name: "Yandex Mail",
    domains: ["yandex.com", "yandex.ru", "ya.ru"],
    mx: ["yandex.net", "yandex.ru"],
    imap: { host: "imap.yandex.com", port: 993 },
    smtp: { host: "smtp.yandex.com", port: 465 },
    sentCopy: "append",
    passwords: "app-password",
  },
]

const settingsOf = ({ domains: _domains, mx: _mx, ...settings }: Preset): ProviderSettings =>
  settings

export interface DiscoveryResult {
  readonly source: "preset" | "mx" | "srv"
  readonly settings: ProviderSettings
}

const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([promise.catch(() => null), Bun.sleep(ms).then(() => null)])

const srvEndpoint = async (
  dns: Discovery,
  candidates: ReadonlyArray<readonly [string, number]>,
): Promise<Endpoint | null> => {
  for (const [name, port] of candidates) {
    const records = await withTimeout(dns.srv(name), 3000)
    const record = records?.find((entry) => entry.name !== "" && entry.name !== ".")
    if (record === undefined || record.port !== port) continue
    try {
      return { host: hostName(record.name, "srv"), port }
    } catch {
      continue
    }
  }
  return null
}

/** Settings for `email`'s domain, or null when nothing is known. */
export const discover = async (dns: Discovery, email: string): Promise<DiscoveryResult | null> => {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase()
  const preset = PRESETS.find((entry) => entry.domains.includes(domain))
  if (preset !== undefined) return { source: "preset", settings: settingsOf(preset) }
  const exchanges = (await withTimeout(dns.mx(domain), 3000)) ?? []
  for (const exchange of exchanges) {
    const host = exchange.toLowerCase().replace(/\.$/, "")
    const byMx = PRESETS.find((entry) =>
      entry.mx.some((suffix) => host === suffix || host.endsWith(`.${suffix}`)),
    )
    if (byMx !== undefined) return { source: "mx", settings: settingsOf(byMx) }
  }
  const imap = await srvEndpoint(dns, [
    [`_imaps._tcp.${domain}`, 993],
    [`_imap._tcp.${domain}`, 143],
  ])
  const smtp = await srvEndpoint(dns, [
    [`_submissions._tcp.${domain}`, 465],
    [`_submission._tcp.${domain}`, 587],
  ])
  if (imap === null || smtp === null) return null
  return {
    source: "srv",
    settings: { id: "custom", name: domain, imap, smtp, sentCopy: "append", passwords: "password" },
  }
}
