/**
 * Whether the receiving server vouches for a message's From domain (RFC 8601
 * `Authentication-Results`). Anyone can write that header into a message, so only one counts:
 * the topmost, when it sits above every `Received` header (receiving servers add theirs on top,
 * so a sender's copy is always below the server's `Received`) and names as its authserv-id a
 * host of the account's own mail provider. That header counts when it says `dmarc=pass` for the
 * From domain, or `dkim=pass` for a domain the From domain is, or is under. Anything else is
 * "not verified".
 */

/** The registrable part of a host name, roughly: `mail.example.co.uk` → `example.co.uk`. */
export const siteOf = (host: string): string => {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".")
  const last = labels.at(-1) ?? ""
  const second = labels.at(-2) ?? ""
  const count =
    last.length === 2 &&
    ["co", "com", "net", "org", "ac", "gov", "edu", "ne", "or"].includes(second)
      ? 3
      : 2
  return labels.slice(-count).join(".")
}

/** Providers whose receiving servers use another site than their mail addresses. */
const SAME_PROVIDER: Readonly<Record<string, ReadonlyArray<string>>> = {
  "gmail.com": ["google.com"],
  "googlemail.com": ["google.com"],
}

/** The sites whose servers may vouch for mail to an account: its address's and its IMAP host's. */
export const trustedSites = (email: string, imapHost: string): ReadonlyArray<string> => {
  const sites = [siteOf(email.split("@").at(-1) ?? ""), siteOf(imapHost)]
  return [...new Set(sites.flatMap((site) => [site, ...(SAME_PROVIDER[site] ?? [])]))]
}

const within = (domain: string, parent: string) =>
  parent !== "" && (domain === parent || domain.endsWith(`.${parent}`))

/** Header fields in order, unfolded, with lowercase names. */
const fields = (headers: string): Array<{ name: string; value: string }> =>
  headers
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/)
    .map((line) => /^([!-9;-~]+):\s*(.*)$/.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ name: match[1]!.toLowerCase(), value: match[2]! }))

/** Comments `( … )` removed, as RFC 8601 values may carry them anywhere. */
const withoutComments = (value: string): string => {
  let out = ""
  let depth = 0
  for (const char of value) {
    if (char === "(") depth++
    else if (char === ")" && depth > 0) depth--
    else if (depth === 0) out += char
  }
  return out
}

const propertyOf = (result: string, key: string): string | null => {
  const match = new RegExp(`(?:^|\\s)${key.replace(".", "\\.")}=("?)([^\\s";]+)\\1`, "i").exec(
    result,
  )
  return match === null ? null : match[2]!.toLowerCase()
}

/**
 * True when the account's receiving server says the From domain authenticated. `headers` are the
 * message's `Authentication-Results` and `Received` fields in their original order.
 */
export const senderVerified = (
  headers: string,
  fromAddress: string,
  sites: ReadonlyArray<string>,
): boolean => {
  const fromDomain = (fromAddress.split("@").at(-1) ?? "").toLowerCase()
  if (fromDomain === "" || !fromAddress.includes("@")) return false
  const all = fields(headers)
  const top = all.findIndex((field) => field.name === "authentication-results")
  const received = all.findIndex((field) => field.name === "received")
  // No Received at all, or one above it: the header cannot be placed as the server's own.
  if (top === -1 || received === -1 || top > received) return false
  const [serv, ...results] = withoutComments(all[top]!.value).split(";")
  const authserv = (serv ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? ""
  if (!sites.some((site) => within(authserv, site))) return false
  return results.some((raw) => {
    const result = raw.trim()
    const method = /^([a-z0-9-]+)\s*=\s*([a-z]+)/i.exec(result)
    if (method === null || method[2]!.toLowerCase() !== "pass") return false
    switch (method[1]!.toLowerCase()) {
      case "dmarc":
        return propertyOf(result, "header.from") === fromDomain
      case "dkim": {
        const signer =
          propertyOf(result, "header.d") ??
          propertyOf(result, "header.i")?.split("@").at(-1) ??
          null
        // Aligned (relaxed): the From domain is the signing domain or under it, and the signing
        // domain is a whole site, not a public suffix.
        return (
          signer !== null &&
          signer.includes(".") &&
          within(fromDomain, signer) &&
          siteOf(signer) === siteOf(fromDomain)
        )
      }
      default:
        return false
    }
  })
}
